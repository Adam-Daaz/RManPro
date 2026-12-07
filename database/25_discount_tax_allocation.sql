-- ============================================================================
-- RMan — 25_discount_tax_allocation.sql
-- Make order totals agree with the VAT actually charged after a discount.
--
-- Order-level discounts are allocated across the lines (see
-- services/tax.js applyDiscountToLines), so each line already stores its
-- discounted net and the VAT inside it. Subtracting discount_total again would
-- take the discount twice, and keeping the line VAT unreduced reported more tax
-- than the guest paid. From here discount_total is a reporting figure and
-- grand_total is the sum of its lines.
-- ============================================================================

CREATE OR REPLACE FUNCTION recalc_order_total(p_order_id UUID) RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
    v_net NUMERIC(12, 2);
    v_tax NUMERIC(12, 2);
BEGIN
    SELECT COALESCE(SUM(line_total), 0), COALESCE(SUM(line_tax_amount), 0)
      INTO v_net, v_tax
      FROM order_items
     WHERE order_id = p_order_id;

    UPDATE orders o
       SET subtotal    = v_net,
           tax_amount  = v_tax,
           grand_total = v_net + v_tax
                         + o.service_charge + o.delivery_fee + o.rounding_adjustment
     WHERE o.id = p_order_id;
END;
$$;
