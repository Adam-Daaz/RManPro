-- Ticket locking for KDS: track who claimed a ticket and when.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS locked_by uuid REFERENCES staff(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS locked_at timestamptz;
