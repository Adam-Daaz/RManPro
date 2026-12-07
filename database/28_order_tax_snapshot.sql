-- ============================================================================
-- RMan — 28_order_tax_snapshot.sql
--
-- orders.tax_mode/tax_rate are the invoice snapshot: they decide how the fee VAT
-- is split in buildInvoice and must describe the same rule the order was priced
-- with. The insert never wrote them, so every order kept the column defaults
-- ('inclusive', 0.15) even in an exclusive restaurant, and its UBL invoice would
-- have declared VAT-inclusive fees while the totals charged VAT on top.
--
-- Recalculate the function from that snapshot instead of the restaurant row too:
-- a later rate change must not rewrite an open order's total.
-- ============================================================================

CREATE OR REPLACE FUNCTION recalc_order_total(p_order_id UUID) RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
    v_net             NUMERIC(12, 2);
    v_line_tax        NUMERIC(12, 2);
    v_mode            TEXT;
    v_rate            NUMERIC(5, 4);
    v_service         NUMERIC(12, 2);
    v_delivery        NUMERIC(12, 2);
    v_service_taxable BOOLEAN;
    v_delivery_taxable BOOLEAN;
    v_fee_tax         NUMERIC(12, 2) := 0;
    v_rounding        NUMERIC(12, 2);
BEGIN
    SELECT COALESCE(SUM(line_total), 0), COALESCE(SUM(line_tax_amount), 0)
      INTO v_net, v_line_tax
      FROM order_items
     WHERE order_id = p_order_id;

    -- tax_mode/tax_rate come from the order (the snapshot the lines were priced
    -- with); the taxable flags stay restaurant configuration.
    SELECT o.service_charge, o.delivery_fee, o.tax_mode, o.tax_rate,
           r.service_charge_taxable, r.delivery_fee_taxable,
           COALESCE(o.rounding_adjustment, 0)
      INTO v_service, v_delivery, v_mode, v_rate,
           v_service_taxable, v_delivery_taxable, v_rounding
      FROM orders o
      JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.id = p_order_id;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF v_mode = 'inclusive' THEN
        IF v_service_taxable THEN
            v_fee_tax := v_fee_tax + ROUND(v_service * v_rate / (1 + v_rate), 2);
        END IF;
        IF v_delivery_taxable THEN
            v_fee_tax := v_fee_tax + ROUND(v_delivery * v_rate / (1 + v_rate), 2);
        END IF;

        UPDATE orders
           SET subtotal    = v_net,
               tax_amount  = v_line_tax + v_fee_tax,
               grand_total = v_net + v_line_tax + v_service + v_delivery + v_rounding
         WHERE id = p_order_id;
    ELSE
        IF v_service_taxable THEN
            v_fee_tax := v_fee_tax + ROUND(v_service * v_rate, 2);
        END IF;
        IF v_delivery_taxable THEN
            v_fee_tax := v_fee_tax + ROUND(v_delivery * v_rate, 2);
        END IF;

        UPDATE orders
           SET subtotal    = v_net,
               tax_amount  = v_line_tax + v_fee_tax,
               grand_total = v_net + v_line_tax + v_service + v_delivery + v_fee_tax + v_rounding
         WHERE id = p_order_id;
    END IF;
END;
$$;

-- The stored snapshot was never written, so the restaurant's current setting is
-- the only evidence of the rule those orders were priced with.
UPDATE orders o
   SET tax_mode = r.tax_mode,
       tax_rate = r.tax_rate
  FROM restaurants r
 WHERE r.id = o.restaurant_id
   AND (o.tax_mode IS DISTINCT FROM r.tax_mode OR o.tax_rate IS DISTINCT FROM r.tax_rate);
