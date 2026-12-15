-- RMan — 58_idempotency_order_status.sql
-- Allow idempotency keys for kitchen status updates (recall and status changes).
ALTER TABLE idempotency_keys DROP CONSTRAINT IF EXISTS idempotency_keys_scope_check;
ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_scope_check
  CHECK (scope IN ('orders.create', 'orders.pay', 'orders.status', 'refunds.create', 'sync.orders'));