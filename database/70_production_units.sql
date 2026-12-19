-- ============================================================================
-- RMan — 70_production_units.sql
-- وحدات الإنتاج (Production Units): كل وحدة مطبخ/بار/حلويات... لها طابعتها
-- وشاشتها، والتوجيه يتم حسب الصنف ثم التصنيف ثم الوحدة الافتراضية للفرع.
--
-- القواعد:
--   * branch_id = NULL  → الوحدة تخدم كل الفروع.
--   * order_items.production_unit_id لقطة (snapshot) تُثبَّت وقت الطلب، فتغيير
--     التوجيه لاحقًا لا يغيّر طلبًا مفتوحًا.
--   * العمود legacy categories.station يبقى كما هو (التقارير والـ sync تعتمد عليه)
--     ويُزامَن من station_kind للوحدة عند الإسناد.
-- ============================================================================

CREATE TABLE IF NOT EXISTS production_units (
    id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    branch_id     UUID        REFERENCES branches (id) ON DELETE CASCADE,
    name          TEXT        NOT NULL CHECK (length(btrim(name)) > 0),
    name_en       TEXT,
    -- نوع المحطة القديم: يبقى مفتاحًا احتياطيًا لمطابقة الطابعة في print-agent.
    station_kind  TEXT        NOT NULL DEFAULT 'kitchen'
                  CHECK (station_kind IN ('kitchen', 'bar', 'cashier')),
    -- مفتاح الطابعة في PRINT_STATIONS للـ agent (مثل: kitchen-hot). NULL = طابعة station_kind.
    printer_key   TEXT        CHECK (printer_key IS NULL OR printer_key ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
    print_enabled BOOLEAN     NOT NULL DEFAULT TRUE,
    kds_enabled   BOOLEAN     NOT NULL DEFAULT TRUE,
    is_default    BOOLEAN     NOT NULL DEFAULT FALSE,
    is_active     BOOLEAN     NOT NULL DEFAULT TRUE,
    sort_order    INTEGER     NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- اسم فريد داخل نطاقه (مطعم + فرع أو كل الفروع)، بين الوحدات الفعّالة.
CREATE UNIQUE INDEX IF NOT EXISTS uq_production_units_name
    ON production_units (restaurant_id, COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name))
    WHERE is_active;

-- وحدة افتراضية واحدة فقط لكل نطاق.
CREATE UNIQUE INDEX IF NOT EXISTS uq_production_units_default
    ON production_units (restaurant_id, COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid))
    WHERE is_default AND is_active;

CREATE INDEX IF NOT EXISTS idx_production_units_restaurant
    ON production_units (restaurant_id, is_active, sort_order);

DROP TRIGGER IF EXISTS trg_production_units_updated_at ON production_units;
CREATE TRIGGER trg_production_units_updated_at BEFORE UPDATE ON production_units
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- أعمدة الربط
-- ---------------------------------------------------------------------------
ALTER TABLE categories
    ADD COLUMN IF NOT EXISTS production_unit_id UUID REFERENCES production_units (id) ON DELETE SET NULL;
ALTER TABLE menu_items
    ADD COLUMN IF NOT EXISTS production_unit_id UUID REFERENCES production_units (id) ON DELETE SET NULL;
ALTER TABLE order_items
    ADD COLUMN IF NOT EXISTS production_unit_id UUID REFERENCES production_units (id) ON DELETE SET NULL;
ALTER TABLE print_jobs
    ADD COLUMN IF NOT EXISTS production_unit_id UUID REFERENCES production_units (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS printer_key TEXT;

CREATE INDEX IF NOT EXISTS idx_categories_unit ON categories (production_unit_id) WHERE production_unit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_menu_items_unit ON menu_items (production_unit_id) WHERE production_unit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_order_items_unit ON order_items (production_unit_id) WHERE production_unit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_print_jobs_unit ON print_jobs (order_id, production_unit_id) WHERE order_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- الوحدات الافتراضية لمطعم: مطبخ (افتراضي) + بار + كاشير.
-- وحدة الكاشير لا تطبع تذاكر ولا تظهر على الـ KDS افتراضيًا (أصناف تُسلَّم من الكاشير).
-- idempotent: لا تفعل شيئًا إن كان للمطعم وحدات.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ensure_default_production_units(p_restaurant_id UUID)
RETURNS INTEGER AS $$
DECLARE
    created INTEGER := 0;
BEGIN
    IF EXISTS (SELECT 1 FROM production_units WHERE restaurant_id = p_restaurant_id) THEN
        RETURN 0;
    END IF;

    INSERT INTO production_units
        (restaurant_id, name, name_en, station_kind, print_enabled, kds_enabled, is_default, sort_order)
    VALUES
        (p_restaurant_id, 'المطبخ', 'Kitchen', 'kitchen', TRUE,  TRUE,  TRUE,  1),
        (p_restaurant_id, 'البار',  'Bar',     'bar',     TRUE,  TRUE,  FALSE, 2),
        (p_restaurant_id, 'الكاشير', 'Cashier', 'cashier', FALSE, FALSE, FALSE, 3);
    GET DIAGNOSTICS created = ROW_COUNT;

    -- اربط كل تصنيف بالوحدة المطابقة لـ station القديم.
    UPDATE categories c
       SET production_unit_id = pu.id
      FROM production_units pu
     WHERE c.restaurant_id = p_restaurant_id
       AND pu.restaurant_id = p_restaurant_id
       AND pu.branch_id IS NULL
       AND pu.station_kind = c.station
       AND c.production_unit_id IS NULL;

    RETURN created;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- التوجيه: الصنف ← التصنيف ← افتراضي الفرع ← افتراضي عام.
-- وحدة تخص فرعًا آخر أو معطّلة تُتجاهل (يسقط التوجيه للمستوى التالي).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION resolve_production_unit(
    p_restaurant_id UUID,
    p_branch_id     UUID,
    p_menu_item_id  UUID
) RETURNS UUID AS $$
    WITH item AS (
        SELECT mi.production_unit_id AS item_unit, c.production_unit_id AS cat_unit
          FROM menu_items mi
          JOIN categories c ON c.id = mi.category_id
         WHERE mi.id = p_menu_item_id AND mi.restaurant_id = p_restaurant_id
    ), usable AS (
        SELECT pu.id
          FROM production_units pu
         WHERE pu.restaurant_id = p_restaurant_id
           AND pu.is_active
           AND (pu.branch_id IS NULL OR pu.branch_id = p_branch_id)
    )
    SELECT COALESCE(
        (SELECT item_unit FROM item WHERE item_unit IN (SELECT id FROM usable)),
        (SELECT cat_unit  FROM item WHERE cat_unit  IN (SELECT id FROM usable)),
        (SELECT id FROM production_units
          WHERE restaurant_id = p_restaurant_id AND is_active AND is_default
            AND branch_id = p_branch_id LIMIT 1),
        (SELECT id FROM production_units
          WHERE restaurant_id = p_restaurant_id AND is_active AND is_default
            AND branch_id IS NULL LIMIT 1)
    );
$$ LANGUAGE sql STABLE;

-- لقطة الوحدة على بند الطلب عند الإدخال (تغطي كل مسارات الإنشاء: POS، عام، sync، إضافة بنود).
CREATE OR REPLACE FUNCTION trg_order_items_set_production_unit() RETURNS trigger AS $$
BEGIN
    IF NEW.production_unit_id IS NULL AND NEW.menu_item_id IS NOT NULL THEN
        NEW.production_unit_id := resolve_production_unit(
            NEW.restaurant_id,
            (SELECT o.branch_id FROM orders o WHERE o.id = NEW.order_id),
            NEW.menu_item_id
        );
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_order_items_production_unit ON order_items;
CREATE TRIGGER trg_order_items_production_unit
    BEFORE INSERT ON order_items
    FOR EACH ROW EXECUTE FUNCTION trg_order_items_set_production_unit();

-- ---------------------------------------------------------------------------
-- backfill: وحدات افتراضية لكل مطعم موجود.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN SELECT id FROM restaurants LOOP
        PERFORM ensure_default_production_units(r.id);
    END LOOP;
END $$;
