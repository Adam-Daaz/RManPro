-- ============================================================================
-- RMan — 87_reservation_seating.sql
-- Atlas phase 6: seat a reservation and auto-close the no-shows.
--
-- The booking already carries its table and its order slot. This migration adds
-- the moment the guest actually sat down, so the book can tell a seated party
-- from one still waiting, and the no-show sweep can skip it.
--
-- Grace time is not a column: it lives in restaurants.settings as
-- `reservation_grace_minutes` (default 20), like the other app settings.
-- ============================================================================

ALTER TABLE table_reservations
    ADD COLUMN IF NOT EXISTS seated_at TIMESTAMPTZ;

-- The sweep looks for unseated open bookings older than the grace time.
CREATE INDEX IF NOT EXISTS idx_table_reservations_no_show_sweep
    ON table_reservations (restaurant_id, status, reserved_at)
    WHERE seated_at IS NULL;
