-- Add a version counter for multi-chef concurrency control.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;

-- Bump the version on every status update.
CREATE OR REPLACE FUNCTION bump_order_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.version := COALESCE(OLD.version, 1) + 1;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_orders_bump_version ON orders;
CREATE TRIGGER trg_orders_bump_version
    BEFORE UPDATE OF status ON orders
    FOR EACH ROW
    EXECUTE FUNCTION bump_order_version();
