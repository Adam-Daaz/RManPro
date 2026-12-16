-- ============================================================================
-- RMan — 62_demo_recovery_seed.sql
-- Demo rows so the Stage 7 and 8 screens are not empty on a seeded copy:
--   * two ingredients with recent usage and low stock that appear in the
--     purchase suggestions table;
--   * one failed print job and one stuck printing job that appear in the
--     print recovery table.
-- Only touches the seeded demo restaurant (a0000000-...-0001). A real
-- database has no such restaurant, so this migration inserts nothing there.
-- Fixed ids keep it idempotent.
-- ============================================================================

DO $$
DECLARE
    r_id UUID := 'a0000000-0000-0000-0000-000000000001';
    b_id UUID;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM restaurants WHERE id = r_id) THEN
        RETURN;
    END IF;

    -- Pick the default active branch, or any active branch, or create Main.
    -- Suggestions only read active branches.
    SELECT b.id INTO b_id
      FROM branches b
     WHERE b.restaurant_id = r_id AND b.is_active
     ORDER BY b.is_default DESC, b.created_at ASC, b.id ASC
     LIMIT 1;
    IF b_id IS NULL THEN
        INSERT INTO branches (restaurant_id, name, is_default, is_active)
        VALUES (r_id, 'Main', TRUE, TRUE)
        RETURNING id INTO b_id;
    END IF;

    -- Purchase suggestions: stock below the target, with 30-day usage.
    INSERT INTO inventory_stock
        (restaurant_id, inventory_item_id, branch_id, quantity, min_quantity)
    SELECT r_id, i.id, b_id, v.qty, v.min_qty
      FROM (VALUES
          ('91000000-0000-0000-0000-000000000001'::uuid, 4::numeric, 5::numeric),
          ('91000000-0000-0000-0000-000000000002'::uuid, 2::numeric, 6::numeric)
      ) AS v(item_id, qty, min_qty)
      JOIN inventory_items i ON i.id = v.item_id AND i.restaurant_id = r_id
    ON CONFLICT (inventory_item_id, branch_id)
    DO UPDATE SET quantity = EXCLUDED.quantity, min_quantity = EXCLUDED.min_quantity;

    INSERT INTO inventory_transactions
        (id, restaurant_id, inventory_item_id, branch_id, type, qty_change, note, created_at)
    SELECT v.id, r_id, i.id, b_id, 'usage', v.qty, 'Demo consumption', now() - interval '5 days'
      FROM (VALUES
          (6290001::bigint, '91000000-0000-0000-0000-000000000001'::uuid, -45::numeric),
          (6290002::bigint, '91000000-0000-0000-0000-000000000002'::uuid, -60::numeric)
      ) AS v(id, item_id, qty)
      JOIN inventory_items i ON i.id = v.item_id AND i.restaurant_id = r_id
    ON CONFLICT (id) DO UPDATE
      SET branch_id = EXCLUDED.branch_id,
          inventory_item_id = EXCLUDED.inventory_item_id,
          qty_change = EXCLUDED.qty_change,
          created_at = EXCLUDED.created_at;

    -- Print recovery: one failed job and one job stuck in printing.
    INSERT INTO print_jobs
        (id, restaurant_id, type, station, payload, status, attempts, last_error,
         created_at, updated_at)
    SELECT v.id, r_id, v.type, v.station, '{"demo": true}'::jsonb, v.status, v.attempts,
           v.last_error, now() - v.age, now() - v.age
      FROM (VALUES
          ('93000000-0000-0000-0000-000000000001'::uuid, 'receipt', 'cashier', 'failed', 5,
           'printer offline (demo)'::text, interval '30 minutes'),
          ('93000000-0000-0000-0000-000000000002'::uuid, 'kitchen_ticket', 'kitchen', 'printing', 1,
           NULL::text, interval '15 minutes')
      ) AS v(id, type, station, status, attempts, last_error, age)
    ON CONFLICT (id) DO NOTHING;
END
$$;
