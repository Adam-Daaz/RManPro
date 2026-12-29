ALTER TABLE table_reservations
  ADD COLUMN IF NOT EXISTS guest_email TEXT;
