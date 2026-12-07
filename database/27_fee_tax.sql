-- ============================================================================
-- RMan — 27_fee_tax.sql
-- VAT on delivery fees and service charges.
--
-- The restaurant row already carried `delivery_fee_taxable` and
-- `service_charge_taxable`, but order totals ignored both: a delivery fee was
-- charged with no VAT on it and `service_charge_rate` was never applied.
--
-- Rule (same as prices): `tax_mode = 'inclusive'` means the fee already
-- contains its VAT, so the fee stays part of the total and the VAT is reported
-- inside it; `exclusive` means the fee is net and its VAT is added on top.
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

    SELECT o.service_charge, o.delivery_fee, r.tax_mode, r.tax_rate,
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
        -- The fee already contains VAT: report the VAT inside it, do not add it.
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
        -- The fee is a net amount, so its VAT is added to the total.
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
