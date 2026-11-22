-- ============================================================================
-- RMan — 13_inventory_idempotency.sql
-- Idempotency keys for inventory movement posts (safe retries).
-- ============================================================================

ALTER TABLE inventory_transactions
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

UPDATE inventory_transactions
   SET idempotency_key = gen_random_uuid()::text
 WHERE idempotency_key IS NULL;

ALTER TABLE inventory_transactions
    ALTER COLUMN idempotency_key SET NOT NULL,
    ALTER COLUMN idempotency_key SET DEFAULT gen_random_uuid()::text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_transactions_idempotency
    ON inventory_transactions (restaurant_id, idempotency_key);
