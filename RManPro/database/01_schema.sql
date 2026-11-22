-- ============================================================================
-- RMan — 01_schema.sql
-- الجداول الأساسية الثمانية + الفهارس + Triggers (الدفعة 1أ).
-- الجداول الباقية تأتي في 02_auth_migration.sql … 12_printing.sql.
--
-- يُطبَّق على قاعدة فارغة مرة واحدة؛ تتبّع التطبيق في schema_migrations
-- عبر migrate.sh (pg_advisory_lock).
--
-- الاصطلاحات:
--   * كل جدول تشغيلي يحمل restaurant_id مباشرة (عزل الفروع — §16.12).
--   * المبالغ NUMERIC(12,2) بالريال، الكميات NUMERIC(10,3)، النسب NUMERIC(5,4).
--   * order_items.line_total صافي البند قبل الضريبة، والضريبة في line_tax_amount.
--     subtotal = Σ line_total، وgrand_total = subtotal − discount_total
--     + tax_amount + service_charge + delivery_fee + rounding_adjustment (§16.4).
--   * الحذف المنطقي (is_active) للأصناف والموظفين والطاولات، لا حذف تاريخي.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) restaurants — الفرع/المنشأة (tenant) وإعداداته الضريبية
-- ----------------------------------------------------------------------------
CREATE TABLE restaurants (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name                      TEXT        NOT NULL,
    legal_name                TEXT,
    vat_number                TEXT,
    cr_number                 TEXT,
    phone                     TEXT,
    address                   TEXT,
    timezone                  TEXT        NOT NULL DEFAULT 'Asia/Riyadh',
    currency                  CHAR(3)     NOT NULL DEFAULT 'SAR',
    tax_mode                  TEXT        NOT NULL DEFAULT 'inclusive'
                              CHECK (tax_mode IN ('inclusive', 'exclusive')),
    tax_rate                  NUMERIC(5, 4) NOT NULL DEFAULT 0.15
                              CHECK (tax_rate >= 0 AND tax_rate <= 1),
    service_charge_rate       NUMERIC(5, 4) NOT NULL DEFAULT 0
                              CHECK (service_charge_rate >= 0 AND service_charge_rate <= 1),
    service_charge_taxable    BOOLEAN     NOT NULL DEFAULT TRUE,
    delivery_fee_taxable      BOOLEAN     NOT NULL DEFAULT TRUE,
    cash_difference_tolerance NUMERIC(12, 2) NOT NULL DEFAULT 5 CHECK (cash_difference_tolerance >= 0),
    offline_max_order_total   NUMERIC(12, 2) NOT NULL DEFAULT 500 CHECK (offline_max_order_total >= 0),
    is_active                 BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 2) staff — الموظفون والأدوار (الجلسات في 02، الورديات في 03)
-- ----------------------------------------------------------------------------
CREATE TABLE staff (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id  UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    name           TEXT        NOT NULL,
    phone          TEXT        NOT NULL,
    role           TEXT        NOT NULL
                   CHECK (role IN ('admin', 'manager', 'cashier', 'waiter', 'chef', 'driver')),
    password_hash  TEXT,
    pin_hash       TEXT,
    monthly_salary NUMERIC(12, 2) CHECK (monthly_salary >= 0),
    hired_at       DATE,
    last_login_at  TIMESTAMPTZ,
    is_active      BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- admin/manager يدخلون بكلمة سر، وبقية الأدوار بـ PIN — لكن لا حساب بلا أي منهما.
    CONSTRAINT staff_credentials_present
        CHECK (password_hash IS NOT NULL OR pin_hash IS NOT NULL),
    CONSTRAINT staff_phone_unique_per_restaurant UNIQUE (restaurant_id, phone)
);

-- ----------------------------------------------------------------------------
-- 3) tables — طاولات الصالة
-- ----------------------------------------------------------------------------
CREATE TABLE tables (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    table_number  INTEGER     NOT NULL CHECK (table_number > 0),
    capacity      INTEGER     NOT NULL DEFAULT 4 CHECK (capacity > 0),
    area          TEXT,
    status        TEXT        NOT NULL DEFAULT 'free'
                  CHECK (status IN ('free', 'occupied', 'reserved', 'cleaning')),
    is_active     BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT tables_number_unique_per_restaurant UNIQUE (restaurant_id, table_number)
);

-- ----------------------------------------------------------------------------
-- 4) categories — فئات المنيو (+ محطة الطباعة المرتبطة بالقسم)
-- ----------------------------------------------------------------------------
CREATE TABLE categories (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    name          TEXT        NOT NULL,
    name_en       TEXT,
    station       TEXT        NOT NULL DEFAULT 'kitchen'
                  CHECK (station IN ('kitchen', 'bar', 'cashier')),
    sort_order    INTEGER     NOT NULL DEFAULT 0,
    is_active     BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT categories_name_unique_per_restaurant UNIQUE (restaurant_id, name)
);

-- ----------------------------------------------------------------------------
-- 5) menu_items — الأصناف والأسعار
-- ----------------------------------------------------------------------------
CREATE TABLE menu_items (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    category_id   UUID        NOT NULL REFERENCES categories (id) ON DELETE RESTRICT,
    code          TEXT,
    name          TEXT        NOT NULL,
    name_en       TEXT,
    description   TEXT,
    price         NUMERIC(12, 2) NOT NULL CHECK (price >= 0),
    cost          NUMERIC(12, 2) CHECK (cost >= 0),
    is_available  BOOLEAN     NOT NULL DEFAULT TRUE,
    is_active     BOOLEAN     NOT NULL DEFAULT TRUE,
    image_url     TEXT,
    sort_order    INTEGER     NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT menu_items_code_unique_per_restaurant UNIQUE (restaurant_id, code)
);

-- ----------------------------------------------------------------------------
-- 6) customers — العملاء ونقاط الولاء
-- ----------------------------------------------------------------------------
CREATE TABLE customers (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id  UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    name           TEXT,
    phone          TEXT        NOT NULL,
    email          TEXT,
    address        TEXT,
    loyalty_points INTEGER     NOT NULL DEFAULT 0 CHECK (loyalty_points >= 0),
    total_spent    NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (total_spent >= 0),
    orders_count   INTEGER     NOT NULL DEFAULT 0 CHECK (orders_count >= 0),
    notes          TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT customers_phone_unique_per_restaurant UNIQUE (restaurant_id, phone)
);

-- ----------------------------------------------------------------------------
-- 7) orders — الطلبات (الدفع التفصيلي في 07، الفاتورة في 09)
-- ----------------------------------------------------------------------------
CREATE TABLE orders (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id       UUID        NOT NULL REFERENCES restaurants (id) ON DELETE RESTRICT,
    order_number        BIGINT      GENERATED BY DEFAULT AS IDENTITY,
    order_type          TEXT        NOT NULL DEFAULT 'dine_in'
                        CHECK (order_type IN ('dine_in', 'takeaway', 'delivery')),
    status              TEXT        NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'confirmed', 'preparing', 'ready',
                                          'served', 'out_for_delivery', 'delivered',
                                          'paid', 'failed', 'cancelled')),
    payment_status      TEXT        NOT NULL DEFAULT 'unpaid'
                        CHECK (payment_status IN ('unpaid', 'partial', 'paid',
                                                  'partially_refunded', 'refunded')),
    table_id            UUID        REFERENCES tables (id) ON DELETE SET NULL,
    customer_id         UUID        REFERENCES customers (id) ON DELETE SET NULL,
    driver_id           UUID        REFERENCES staff (id) ON DELETE SET NULL,
    -- FK → shifts(id) يُضاف في 06_shifts_migration.sql بعد إنشاء الجدول.
    shift_id            UUID,
    created_by          UUID        REFERENCES staff (id) ON DELETE SET NULL,
    delivery_address    TEXT,
    delivery_fee        NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (delivery_fee >= 0),
    service_charge      NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (service_charge >= 0),
    -- snapshot الضريبة والإجماليات (§16.4) — تُحسب على مستوى البند ثم تُجمَّع.
    subtotal            NUMERIC(12, 2) NOT NULL DEFAULT 0,
    discount_total      NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (discount_total >= 0),
    tax_mode            TEXT        NOT NULL DEFAULT 'inclusive'
                        CHECK (tax_mode IN ('inclusive', 'exclusive')),
    tax_rate            NUMERIC(5, 4) NOT NULL DEFAULT 0.15,
    tax_amount          NUMERIC(12, 2) NOT NULL DEFAULT 0,
    rounding_adjustment NUMERIC(12, 2) NOT NULL DEFAULT 0,
    grand_total         NUMERIC(12, 2) NOT NULL DEFAULT 0,
    notes               TEXT,
    cancellation_reason TEXT,
    -- مفتاح الجهاز في وضع OFFLINE (§16.11) لمنع التكرار عند المزامنة.
    client_uuid         UUID,
    price_mismatch      BOOLEAN     NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at           TIMESTAMPTZ
);

-- ----------------------------------------------------------------------------
-- 8) order_items — بنود الطلب (snapshot كامل وقت البيع)
-- ----------------------------------------------------------------------------
CREATE TABLE order_items (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- منسوخ من الطلب لتسهيل الفهارس وعزل الفروع (§16.12).
    restaurant_id   UUID        NOT NULL REFERENCES restaurants (id) ON DELETE RESTRICT,
    order_id        UUID        NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    menu_item_id    UUID        REFERENCES menu_items (id) ON DELETE SET NULL,
    name_snapshot   TEXT        NOT NULL,
    unit_price      NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
    qty             NUMERIC(10, 3) NOT NULL DEFAULT 1 CHECK (qty > 0),
    modifier_delta  NUMERIC(12, 2) NOT NULL DEFAULT 0,
    line_discount   NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (line_discount >= 0),
    line_tax_rate   NUMERIC(5, 4) NOT NULL DEFAULT 0.15,
    line_tax_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
    line_total      NUMERIC(12, 2) NOT NULL DEFAULT 0,
    -- FK → order_splits(id) يُضاف في 11_splits_discounts.sql.
    split_id        UUID,
    status          TEXT        NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'preparing', 'ready', 'served', 'cancelled')),
    notes           TEXT,
    sort_order      INTEGER     NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- الفهارس — المركّبة تبدأ بـ restaurant_id (§16.12)
-- ----------------------------------------------------------------------------
CREATE INDEX idx_staff_restaurant_role ON staff (restaurant_id, role) WHERE is_active;
CREATE INDEX idx_tables_restaurant_status ON tables (restaurant_id, status) WHERE is_active;
CREATE INDEX idx_categories_restaurant_order ON categories (restaurant_id, sort_order) WHERE is_active;
CREATE INDEX idx_menu_items_category ON menu_items (restaurant_id, category_id, sort_order) WHERE is_active;
CREATE INDEX idx_customers_restaurant_name ON customers (restaurant_id, name);

CREATE UNIQUE INDEX uq_orders_restaurant_number ON orders (restaurant_id, order_number);
CREATE INDEX idx_orders_restaurant_created ON orders (restaurant_id, created_at DESC);
CREATE INDEX idx_orders_restaurant_status ON orders (restaurant_id, status);
CREATE INDEX idx_orders_restaurant_payment_status ON orders (restaurant_id, payment_status);
CREATE INDEX idx_orders_table ON orders (table_id) WHERE table_id IS NOT NULL;
CREATE INDEX idx_orders_customer ON orders (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX idx_orders_driver ON orders (driver_id) WHERE driver_id IS NOT NULL;
CREATE INDEX idx_orders_shift ON orders (shift_id) WHERE shift_id IS NOT NULL;
CREATE UNIQUE INDEX uq_orders_client_uuid ON orders (restaurant_id, client_uuid) WHERE client_uuid IS NOT NULL;

CREATE INDEX idx_order_items_order ON order_items (order_id, sort_order);
CREATE INDEX idx_order_items_item ON order_items (restaurant_id, menu_item_id);
CREATE INDEX idx_order_items_split ON order_items (split_id) WHERE split_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- Triggers
-- ----------------------------------------------------------------------------

-- updated_at تلقائي
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_restaurants_updated_at BEFORE UPDATE ON restaurants
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_staff_updated_at BEFORE UPDATE ON staff
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_tables_updated_at BEFORE UPDATE ON tables
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_categories_updated_at BEFORE UPDATE ON categories
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_menu_items_updated_at BEFORE UPDATE ON menu_items
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_customers_updated_at BEFORE UPDATE ON customers
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_orders_updated_at BEFORE UPDATE ON orders
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_order_items_updated_at BEFORE UPDATE ON order_items
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- إعادة حساب إجمالي الطلب من بنوده (§2.3).
-- الخصومات تُدار في 11، والدفعات في 07، فلا يمسّها هذا الـ trigger.
CREATE OR REPLACE FUNCTION recalc_order_total(p_order_id UUID) RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
    v_net NUMERIC(12, 2);
    v_tax NUMERIC(12, 2);
BEGIN
    SELECT COALESCE(SUM(line_total), 0), COALESCE(SUM(line_tax_amount), 0)
      INTO v_net, v_tax
      FROM order_items
     WHERE order_id = p_order_id;

    UPDATE orders o
       SET subtotal    = v_net,
           tax_amount  = v_tax,
           grand_total = v_net - o.discount_total + v_tax
                         + o.service_charge + o.delivery_fee + o.rounding_adjustment
     WHERE o.id = p_order_id;
END;
$$;

CREATE OR REPLACE FUNCTION trg_order_items_recalc() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM recalc_order_total(COALESCE(NEW.order_id, OLD.order_id));

    IF TG_OP = 'UPDATE' AND NEW.order_id IS DISTINCT FROM OLD.order_id THEN
        PERFORM recalc_order_total(OLD.order_id);
    END IF;

    RETURN NULL;
END;
$$;

CREATE TRIGGER trg_order_items_totals
    AFTER INSERT OR UPDATE OR DELETE ON order_items
    FOR EACH ROW EXECUTE FUNCTION trg_order_items_recalc();

-- ملاحظة: triggers المخزون (خصم عند confirmed + تنبيه الحد الأدنى) تُنشأ في
-- 04_inventory_migration.sql لأنها تحتاج inventory_usage وinventory_transactions.
