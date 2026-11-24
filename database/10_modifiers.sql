-- ============================================================================
-- RMan — 10_modifiers.sql
-- الإضافات والأحجام والوجبات المركّبة (§16.7).
-- يعتمد على 01_schema.sql، ويكمل FK المؤجّل inventory_usage.modifier_id.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- modifier_groups — مجموعات الإضافات
-- ----------------------------------------------------------------------------
CREATE TABLE modifier_groups (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id  UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    name           TEXT        NOT NULL,
    selection_type TEXT        NOT NULL DEFAULT 'single'
                   CHECK (selection_type IN ('single', 'multi')),
    min_select     INTEGER     NOT NULL DEFAULT 0 CHECK (min_select >= 0),
    max_select     INTEGER     CHECK (max_select IS NULL OR max_select >= 1),
    required       BOOLEAN     NOT NULL DEFAULT FALSE,
    sort_order     INTEGER     NOT NULL DEFAULT 0,
    is_active      BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT modifier_groups_max_ge_min
        CHECK (max_select IS NULL OR max_select >= min_select),
    CONSTRAINT modifier_groups_required_needs_min
        CHECK (NOT required OR min_select >= 1),
    CONSTRAINT modifier_groups_single_max_one
        CHECK (selection_type <> 'single' OR max_select IS NULL OR max_select <= 1),
    CONSTRAINT modifier_groups_name_unique_per_restaurant UNIQUE (restaurant_id, name)
);

CREATE TRIGGER trg_modifier_groups_updated_at BEFORE UPDATE ON modifier_groups
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- modifiers — الخيارات والأحجام
-- ----------------------------------------------------------------------------
CREATE TABLE modifiers (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    group_id      UUID        NOT NULL REFERENCES modifier_groups (id) ON DELETE CASCADE,
    name          TEXT        NOT NULL,
    price_delta   NUMERIC(12, 2) NOT NULL DEFAULT 0,
    is_size       BOOLEAN     NOT NULL DEFAULT FALSE,
    is_available  BOOLEAN     NOT NULL DEFAULT TRUE,
    sort_order    INTEGER     NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT modifiers_name_unique_per_group UNIQUE (group_id, name)
);

CREATE INDEX idx_modifiers_group ON modifiers (group_id, sort_order);
CREATE INDEX idx_modifiers_restaurant ON modifiers (restaurant_id) WHERE is_available;

CREATE TRIGGER trg_modifiers_updated_at BEFORE UPDATE ON modifiers
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- menu_item_modifier_groups — ربط الصنف بالمجموعة (+ تجاوزات min/max)
-- ----------------------------------------------------------------------------
CREATE TABLE menu_item_modifier_groups (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id      UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    menu_item_id       UUID        NOT NULL REFERENCES menu_items (id) ON DELETE CASCADE,
    group_id           UUID        NOT NULL REFERENCES modifier_groups (id) ON DELETE CASCADE,
    min_select_override INTEGER    CHECK (min_select_override IS NULL OR min_select_override >= 0),
    max_select_override INTEGER    CHECK (max_select_override IS NULL OR max_select_override >= 1),
    sort_order         INTEGER     NOT NULL DEFAULT 0,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT menu_item_modifier_groups_unique UNIQUE (menu_item_id, group_id),
    CONSTRAINT menu_item_modifier_groups_overrides
        CHECK (max_select_override IS NULL OR min_select_override IS NULL
               OR max_select_override >= min_select_override)
);

CREATE INDEX idx_menu_item_modifier_groups_item ON menu_item_modifier_groups (menu_item_id, sort_order);
CREATE INDEX idx_menu_item_modifier_groups_group ON menu_item_modifier_groups (group_id);

-- ----------------------------------------------------------------------------
-- order_item_modifiers — اختيارات العميل (snapshot الاسم والسعر)
-- ----------------------------------------------------------------------------
CREATE TABLE order_item_modifiers (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id        UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    order_item_id        UUID        NOT NULL REFERENCES order_items (id) ON DELETE CASCADE,
    modifier_id          UUID        REFERENCES modifiers (id) ON DELETE SET NULL,
    name_snapshot        TEXT        NOT NULL,
    price_delta_snapshot NUMERIC(12, 2) NOT NULL DEFAULT 0,
    qty                  NUMERIC(10, 3) NOT NULL DEFAULT 1 CHECK (qty > 0),
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_order_item_modifiers_item ON order_item_modifiers (order_item_id);
CREATE INDEX idx_order_item_modifiers_modifier ON order_item_modifiers (modifier_id)
    WHERE modifier_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- combo_components — مكوّنات الوجبات المركّبة
-- ----------------------------------------------------------------------------
CREATE TABLE combo_components (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id     UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    parent_item_id    UUID        NOT NULL REFERENCES menu_items (id) ON DELETE CASCADE,
    component_item_id UUID        NOT NULL REFERENCES menu_items (id) ON DELETE RESTRICT,
    qty               NUMERIC(10, 3) NOT NULL DEFAULT 1 CHECK (qty > 0),
    is_swappable      BOOLEAN     NOT NULL DEFAULT TRUE,
    sort_order        INTEGER     NOT NULL DEFAULT 0,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT combo_components_no_self CHECK (parent_item_id <> component_item_id),
    CONSTRAINT combo_components_unique UNIQUE (parent_item_id, component_item_id)
);

CREATE INDEX idx_combo_components_parent ON combo_components (parent_item_id, sort_order);
CREATE INDEX idx_combo_components_component ON combo_components (component_item_id);

-- ----------------------------------------------------------------------------
-- FK المؤجّل من 04_inventory_migration.sql
-- ----------------------------------------------------------------------------
ALTER TABLE inventory_usage
    ADD CONSTRAINT fk_inventory_usage_modifier
    FOREIGN KEY (modifier_id) REFERENCES modifiers (id) ON DELETE CASCADE;
