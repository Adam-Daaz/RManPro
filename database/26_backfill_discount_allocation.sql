-- ============================================================================
-- RMan — 26_backfill_discount_allocation.sql
--
-- Orders discounted before migration 25 kept their discount only in the
-- orders row: their lines were never re-priced, so `recalc_order_total` (which
-- no longer subtracts discount_total) would bring the discount back into the
-- bill the next time anything recalculated it.
--
-- The allocation is derived from the line's base price (unit_price × qty +
-- modifiers − line discount), which allocation never touches, so this is
-- idempotent: running it on already-allocated lines reproduces the same values.
-- ============================================================================

WITH base AS (
    SELECT oi.id,
           oi.order_id,
           ROUND(oi.unit_price * oi.qty
                 + COALESCE(oi.modifier_delta, 0)
                 - COALESCE(oi.line_discount, 0), 2) AS gross
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
     WHERE COALESCE(o.discount_total, 0) > 0
),
per_order AS (
    SELECT order_id, SUM(gross) AS total_gross, COUNT(*) AS line_count
      FROM base
     GROUP BY order_id
),
ranked AS (
    SELECT b.id,
           b.order_id,
           b.gross,
           p.total_gross,
           p.line_count,
           ROW_NUMBER() OVER (PARTITION BY b.order_id ORDER BY b.id) AS rn,
           SUM(b.gross) OVER (
               PARTITION BY b.order_id ORDER BY b.id
               ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
           ) AS cumulative
      FROM base b
      JOIN per_order p ON p.order_id = b.order_id
),
targets AS (
    SELECT r.*,
           ROUND(GREATEST(r.total_gross - COALESCE(o.discount_total, 0), 0), 2) AS target,
           o.restaurant_id
      FROM ranked r
      JOIN orders o ON o.id = r.order_id
),
windows AS (
    SELECT t.*,
           CASE
               WHEN t.rn = t.line_count OR t.total_gross <= 0 THEN t.target
               ELSE ROUND(t.target * t.cumulative / NULLIF(t.total_gross, 0), 2)
           END AS up_to
      FROM targets t
),
alloc AS (
    SELECT w.*,
           ROUND(w.up_to - COALESCE(
               LAG(w.up_to) OVER (PARTITION BY w.order_id ORDER BY w.rn), 0
           ), 2) AS discounted_gross
      FROM windows w
),
split AS (
    SELECT a.id,
           a.restaurant_id,
           a.discounted_gross,
           CASE WHEN r.tax_mode = 'exclusive' THEN a.discounted_gross
                ELSE ROUND(a.discounted_gross / (1 + r.tax_rate), 2)
           END AS net,
           CASE WHEN r.tax_mode = 'exclusive'
                THEN ROUND(a.discounted_gross * r.tax_rate, 2)
                ELSE ROUND(a.discounted_gross - ROUND(a.discounted_gross / (1 + r.tax_rate), 2), 2)
           END AS tax,
           r.tax_rate
      FROM alloc a
      JOIN restaurants r ON r.id = a.restaurant_id
)
UPDATE order_items oi
   SET line_total = s.net,
       line_tax_amount = s.tax,
       line_tax_rate = s.tax_rate
  FROM split s
 WHERE oi.id = s.id;

-- Totals follow the lines again, with the discount already inside them.
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT DISTINCT oi.order_id
          FROM order_items oi
          JOIN orders o ON o.id = oi.order_id
         WHERE COALESCE(o.discount_total, 0) > 0
    LOOP
        PERFORM recalc_order_total(r.order_id);
    END LOOP;
END
$$;
