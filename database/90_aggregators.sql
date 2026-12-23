-- ============================================================================
-- RMan — 90_aggregators.sql
-- Atlas phase 10: orders from HungerStation, Jahez and Talabat.
--
-- A channel is one restaurant on one provider. Its partner key is stored only
-- as a hash; the clear key is shown once when the channel is created.
--
-- `aggregator_menu_map` turns the partner's item code into our menu item.
-- `aggregator_orders` keeps the partner order id so a retry cannot create a
-- second bill. `aggregator_status_pushes` is the outbox: every status change
-- of an aggregated order waits there until the partner accepts it.
-- ============================================================================

CREATE TABLE IF NOT EXISTS aggregator_channels (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    provider      TEXT        NOT NULL
                  CHECK (provider IN ('hungerstation', 'jahez', 'talabat')),
    is_enabled    BOOLEAN     NOT NULL DEFAULT TRUE,
    api_key_hash  TEXT        NOT NULL,
    webhook_url   TEXT,
    webhook_token TEXT,
    branch_id     UUID        REFERENCES branches (id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_aggregator_channels
    ON aggregator_channels (restaurant_id, provider);

DROP TRIGGER IF EXISTS trg_aggregator_channels_updated_at ON aggregator_channels;
CREATE TRIGGER trg_aggregator_channels_updated_at
    BEFORE UPDATE ON aggregator_channels
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS aggregator_menu_map (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id    UUID NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    channel_id       UUID NOT NULL REFERENCES aggregator_channels (id) ON DELETE CASCADE,
    external_item_id TEXT NOT NULL,
    menu_item_id     UUID NOT NULL REFERENCES menu_items (id) ON DELETE CASCADE,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_aggregator_menu_map
    ON aggregator_menu_map (channel_id, external_item_id);

CREATE TABLE IF NOT EXISTS aggregator_orders (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id     UUID NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    channel_id        UUID NOT NULL REFERENCES aggregator_channels (id) ON DELETE CASCADE,
    external_order_id TEXT NOT NULL,
    order_id          UUID REFERENCES orders (id) ON DELETE SET NULL,
    status            TEXT NOT NULL DEFAULT 'accepted'
                      CHECK (status IN ('accepted', 'failed')),
    payload           JSONB,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_aggregator_orders
    ON aggregator_orders (channel_id, external_order_id);
CREATE INDEX IF NOT EXISTS idx_aggregator_orders_order
    ON aggregator_orders (order_id);

CREATE TABLE IF NOT EXISTS aggregator_status_pushes (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id       UUID NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    aggregator_order_id UUID NOT NULL REFERENCES aggregator_orders (id) ON DELETE CASCADE,
    status              TEXT NOT NULL,
    attempts            INTEGER NOT NULL DEFAULT 0,
    pushed_at           TIMESTAMPTZ,
    last_error          TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_aggregator_pushes_pending
    ON aggregator_status_pushes (restaurant_id, created_at)
    WHERE pushed_at IS NULL;
