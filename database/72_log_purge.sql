-- ============================================================================
-- RMan — 72_log_purge.sql
-- Allows an explicit purge to remove the log rows of the orders it erases.
--
-- The log tables stay append-only: UPDATE is always refused, and DELETE is
-- refused unless the current transaction asks for a purge first:
--
--   SET LOCAL rman.allow_log_purge = 'on';
--
-- SET LOCAL dies with the transaction, so the flag never leaks to another
-- request. The demo wipe needs it twice: it deletes order_status_log rows for
-- the orders, and the cascade from order_items reaches order_item_status_log.
-- ============================================================================

CREATE OR REPLACE FUNCTION forbid_order_status_log_mutation() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE'
       AND current_setting('rman.allow_log_purge', true) = 'on' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'order_status_log is append-only'
        USING ERRCODE = 'check_violation';
END;
$$;

CREATE OR REPLACE FUNCTION forbid_order_item_status_log_mutation() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE'
       AND current_setting('rman.allow_log_purge', true) = 'on' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'order_item_status_log is append-only'
        USING ERRCODE = 'check_violation';
END;
$$;
