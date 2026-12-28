-- Reservation reminders + no-show tracking helpers.
ALTER TABLE table_reservations
    ADD COLUMN IF NOT EXISTS reminder_sent BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE table_reservations
    ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_table_reservations_reminder
    ON table_reservations (restaurant_id, status, reserved_at)
    WHERE reminder_sent = FALSE;
