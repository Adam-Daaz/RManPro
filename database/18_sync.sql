-- ============================================================================
-- RMan — 18_sync.sql
-- مزامنة الطلبات المعلّقة على الجهاز + كتالوج «منذ آخر مزامنة».
-- يعتمد على 01_schema.sql و10_modifiers.sql.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- sync_batches — إيصال الدفعة (batch) كما وصلت، حتى لا تُطبَّق مرتين.
-- مفتاح العميل يُخزَّن مع المطعم: دفعة جهاز لا تتعارض مع دفعة جهاز آخر.
-- ----------------------------------------------------------------------------
CREATE TABLE sync_batches (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    batch_id      UUID        NOT NULL,
    created_by    UUID        REFERENCES staff (id) ON DELETE SET NULL,
    -- نتيجة كل عنصر كما أُعيدت للعميل: created / duplicate / conflict مع السبب.
    results       JSONB       NOT NULL DEFAULT '[]'::jsonb,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT sync_batches_unique_per_restaurant UNIQUE (restaurant_id, batch_id)
);

CREATE INDEX idx_sync_batches_time ON sync_batches (restaurant_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- ربط الصنف بالمجموعة كان بلا updated_at، فلا يمكن سحبه «منذ آخر مزامنة».
-- ----------------------------------------------------------------------------
ALTER TABLE menu_item_modifier_groups
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

DROP TRIGGER IF EXISTS trg_menu_item_modifier_groups_updated_at ON menu_item_modifier_groups;
CREATE TRIGGER trg_menu_item_modifier_groups_updated_at
    BEFORE UPDATE ON menu_item_modifier_groups
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- فهارس المزامنة: بحث «ما تغيّر بعد لحظة» مقصور على مطعم واحد ومرتّب بالوقت.
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_categories_sync ON categories (restaurant_id, updated_at, id);
CREATE INDEX IF NOT EXISTS idx_menu_items_sync ON menu_items (restaurant_id, updated_at, id);
CREATE INDEX IF NOT EXISTS idx_modifier_groups_sync ON modifier_groups (restaurant_id, updated_at, id);
CREATE INDEX IF NOT EXISTS idx_modifiers_sync ON modifiers (restaurant_id, updated_at, id);
CREATE INDEX IF NOT EXISTS idx_menu_item_modifier_groups_sync
    ON menu_item_modifier_groups (restaurant_id, updated_at, id);

-- ----------------------------------------------------------------------------
-- فهرس فريد للطلبات حسب مفتاح العميل موجود أصلًا في 01_schema.sql:
-- uq_orders_client_uuid — هو ما يجعل إعادة إرسال الطلب لا تكرره.
-- ----------------------------------------------------------------------------
