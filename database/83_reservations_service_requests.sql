-- ============================================================================
-- RMan — 83_reservations_service_requests.sql
-- Phase 6: table reservations and service requests.
--
-- A reservation is a note on the book: guest, party size, time and table.
-- It starts as `requested` and the cashier moves it to confirmed, completed,
-- cancelled or no_show. There are no reminders and no messages; the plan
-- mirrors URY, which only keeps the state.
--
-- A service request is a call from a table: waiter, bill, water or help.
-- One open request per table and kind is enough, so a partial unique index
-- makes a second tap on the same button a no-op instead of a second row.
-- ============================================================================

CREATE TABLE IF NOT EXISTS table_reservations (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    branch_id     UUID        REFERENCES branches (id) ON DELETE SET NULL,
    table_id      UUID        REFERENCES tables (id) ON DELETE SET NULL,
    guest_name    TEXT        NOT NULL,
    guest_phone   TEXT,
    party_size    INTEGER     NOT NULL CHECK (party_size > 0 AND party_size <= 200),
    reserved_at   TIMESTAMPTZ NOT NULL,
    status        TEXT        NOT NULL DEFAULT 'requested'
                  CHECK (status IN ('requested', 'confirmed', 'completed', 'cancelled', 'no_show')),
    note          TEXT,
    order_id      UUID        REFERENCES orders (id) ON DELETE SET NULL,
    created_by    UUID        REFERENCES staff (id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_table_reservations_day
  ON table_reservations (restaurant_id, reserved_at);
CREATE INDEX IF NOT EXISTS idx_table_reservations_status
  ON table_reservations (restaurant_id, status, reserved_at);

DROP TRIGGER IF EXISTS trg_table_reservations_updated_at ON table_reservations;
CREATE TRIGGER trg_table_reservations_updated_at
    BEFORE UPDATE ON table_reservations
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS service_requests (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    branch_id     UUID        REFERENCES branches (id) ON DELETE SET NULL,
    table_id      UUID        NOT NULL REFERENCES tables (id) ON DELETE CASCADE,
    order_id      UUID        REFERENCES orders (id) ON DELETE SET NULL,
    kind          TEXT        NOT NULL
                  CHECK (kind IN ('waiter', 'bill', 'water', 'help')),
    status        TEXT        NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open', 'done', 'cancelled')),
    note          TEXT,
    created_by    UUID        REFERENCES staff (id) ON DELETE SET NULL,
    closed_by     UUID        REFERENCES staff (id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at     TIMESTAMPTZ
);

-- One open request per table and kind. Closing it frees the slot again.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_service_requests_open
  ON service_requests (restaurant_id, table_id, kind)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS idx_service_requests_open
  ON service_requests (restaurant_id, status, created_at);
