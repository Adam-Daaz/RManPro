"use strict";

/**
 * Migration test for 56_inventory_stock.sql.
 *
 * Runs every schema migration before 56 in a throwaway schema, inserts data in
 * the old shape (quantity + optional branch on inventory_items, movements with
 * no branch), then applies 56 and checks the backfill, constraints and the
 * refreshed stock triggers. Nothing in the public schema is touched.
 */

const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

const MIGRATIONS_DIR = path.resolve(__dirname, "../../database");
const TARGET = "56_inventory_stock.sql";
const SEED_FILES = new Set(["05_seed.sql", "14_modifiers_seed.sql", "39_demo_seed.sql"]);

const R = "11111111-1111-1111-1111-111111111111";
const B1 = "22222222-2222-2222-2222-222222222201";
const B2 = "22222222-2222-2222-2222-222222222202";
const I_LEGACY = "33333333-3333-3333-3333-333333333301";
const I_BRANCH = "33333333-3333-3333-3333-333333333302";
const I_ZERO = "33333333-3333-3333-3333-333333333303";
const TRANSFER = "44444444-4444-4444-4444-444444444401";
const STAFF = "55555555-5555-5555-5555-555555555501";
const CATEGORY = "66666666-6666-6666-6666-666666666601";
const DISH = "77777777-7777-7777-7777-777777777701";
const ORDER = "88888888-8888-8888-8888-888888888801";

let pool;
let client;
let schema;

function migrationFilesBeforeTarget() {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => /^\d+_.*\.sql$/u.test(file))
    .filter((file) => parseInt(file, 10) < parseInt(TARGET, 10))
    .filter((file) => !SEED_FILES.has(file))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
}

async function applySqlFile(fileName) {
  const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, fileName), "utf8");
  await client.query(sql);
}

async function expectDbError(sql, params, code) {
  let error;
  try {
    await client.query(sql, params);
  } catch (err) {
    error = err;
  }
  expect(error).toBeTruthy();
  expect(error.code).toBe(code);
}

async function seedOldShape() {
  await client.query("INSERT INTO restaurants (id, name) VALUES ($1, 'Migration Test')", [R]);
  await client.query(
    `INSERT INTO branches (id, restaurant_id, name, is_default, is_active)
     VALUES ($1, $3, 'Branch One', TRUE, TRUE), ($2, $3, 'Branch Two', FALSE, TRUE)`,
    [B1, B2, R]
  );
  await client.query(
    `INSERT INTO inventory_items (id, restaurant_id, name, unit, quantity, min_quantity, branch_id)
     VALUES ($1, $4, 'Legacy Flour', 'kg', 12.5, 2, NULL),
            ($2, $4, 'Branch Sugar', 'kg', 7, 1, $5),
            ($3, $4, 'Zero Item', 'pcs', 0, 0, NULL)`,
    [I_LEGACY, I_BRANCH, I_ZERO, R, B2]
  );
  await client.query(
    `INSERT INTO inventory_transfers (id, restaurant_id, from_branch_id, to_branch_id, status)
     VALUES ($1, $2, $3, $4, 'completed')`,
    [TRANSFER, R, B1, B2]
  );
  await client.query(
    `INSERT INTO inventory_transactions
       (restaurant_id, inventory_item_id, type, qty_change, qty_after, note, branch_id)
     VALUES
       ($1, $2, 'purchase', 5, 17.5, 'legacy purchase', NULL),
       ($1, $2, 'usage', -2, 15.5, 'legacy usage', NULL),
       ($1, $3, 'purchase', 3, 10, 'branch purchase', $4),
       ($1, $2, 'transfer', -1, 14.5, $5, NULL),
       ($1, $3, 'usage', 2, 8, 'wrong sign usage', $4),
       ($1, $3, 'waste', 1, 7, 'wrong sign waste', $4),
       ($1, $3, 'purchase', -1, 6, 'wrong sign purchase', $4)`,
    [R, I_LEGACY, I_BRANCH, B2, `Transfer ${TRANSFER} out`]
  );
  await client.query(
    "INSERT INTO staff (id, restaurant_id, name, phone, role, password_hash) VALUES ($1, $2, 'Test Admin', '0500000099', 'admin', 'x')",
    [STAFF, R]
  );
}

beforeAll(async () => {
  pool = new Pool({
    connectionString:
      process.env.DATABASE_URL_MIGRATE ||
      process.env.DATABASE_URL ||
      "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant",
  });
  client = await pool.connect();
  schema = `it_inv_mig_${process.pid}_${Date.now()}`;
  await client.query(`CREATE SCHEMA ${schema}`);
  await client.query(`SET search_path TO ${schema}`);

  for (const file of migrationFilesBeforeTarget()) {
    await applySqlFile(file);
  }
  await seedOldShape();
  await applySqlFile(TARGET);
}, 120000);

afterAll(async () => {
  if (client) {
    try {
      await client.query("RESET search_path");
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      client.release();
    }
  }
  if (pool) await pool.end();
});

describe("56_inventory_stock migration", () => {
  it("backfills one stock row per item at its branch or the default branch", async () => {
    const res = await client.query(
      `SELECT inventory_item_id, branch_id, quantity, min_quantity
         FROM inventory_stock
        ORDER BY inventory_item_id`
    );
    const rows = Object.fromEntries(res.rows.map((r) => [r.inventory_item_id, r]));

    expect(rows[I_LEGACY]).toMatchObject({ branch_id: B1, min_quantity: "2.000" });
    expect(Number(rows[I_LEGACY].quantity)).toBe(12.5);
    expect(rows[I_BRANCH]).toMatchObject({ branch_id: B2, min_quantity: "1.000" });
    expect(Number(rows[I_BRANCH].quantity)).toBe(7);
    expect(rows[I_ZERO]).toMatchObject({ branch_id: B1 });
    expect(Number(rows[I_ZERO].quantity)).toBe(0);
  });

  it("backfills movement branches, links transfers and makes branch NOT NULL", async () => {
    const res = await client.query(
      `SELECT inventory_item_id, type, note, branch_id, transfer_id
         FROM inventory_transactions
        ORDER BY id`
    );
    const legacy = res.rows.filter((r) => r.inventory_item_id === I_LEGACY && r.type !== "transfer");
    for (const row of legacy) expect(row.branch_id).toBe(B1);

    const branchRow = res.rows.find((r) => r.note === "branch purchase");
    expect(branchRow.branch_id).toBe(B2);

    const transferRow = res.rows.find((r) => r.type === "transfer");
    expect(transferRow.branch_id).toBe(B1);
    expect(transferRow.transfer_id).toBe(TRANSFER);

    const col = await client.query(
      `SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'inventory_transactions' AND column_name = 'branch_id'`,
      [schema]
    );
    expect(col.rows[0].is_nullable).toBe("NO");
  });

  it("fills the movement branch from the item or the default branch when omitted", async () => {
    const legacy = await client.query(
      `INSERT INTO inventory_transactions (restaurant_id, inventory_item_id, type, qty_change)
       VALUES ($1, $2, 'purchase', 1) RETURNING branch_id`,
      [R, I_LEGACY]
    );
    expect(legacy.rows[0].branch_id).toBe(B1);

    const branch = await client.query(
      `INSERT INTO inventory_transactions (restaurant_id, inventory_item_id, type, qty_change)
       VALUES ($1, $2, 'purchase', 1) RETURNING branch_id`,
      [R, I_BRANCH]
    );
    expect(branch.rows[0].branch_id).toBe(B2);
  });

  it("normalizes legacy rows that break the type sign", async () => {
    const res = await client.query(
      `SELECT note, qty_change FROM inventory_transactions
        WHERE note IN ('wrong sign usage', 'wrong sign waste', 'wrong sign purchase')`
    );
    const byNote = Object.fromEntries(res.rows.map((r) => [r.note, Number(r.qty_change)]));
    expect(byNote["wrong sign usage"]).toBe(-2);
    expect(byNote["wrong sign waste"]).toBe(-1);
    expect(byNote["wrong sign purchase"]).toBe(1);
  });

  it("accepts opening once per item and branch, and enforces the type sign", async () => {
    const opening = await client.query(
      `INSERT INTO inventory_transactions (restaurant_id, inventory_item_id, type, qty_change)
       VALUES ($1, $2, 'opening', 3) RETURNING branch_id`,
      [R, I_ZERO]
    );
    expect(opening.rows[0].branch_id).toBe(B1);

    await expectDbError(
      `INSERT INTO inventory_transactions (restaurant_id, inventory_item_id, type, qty_change, branch_id)
       VALUES ($1, $2, 'opening', 4, $3)`,
      [R, I_ZERO, B1],
      "23505"
    );
    await expectDbError(
      `INSERT INTO inventory_transactions (restaurant_id, inventory_item_id, type, qty_change)
       VALUES ($1, $2, 'usage', 1)`,
      [R, I_LEGACY],
      "23514"
    );
    await expectDbError(
      `INSERT INTO inventory_transactions (restaurant_id, inventory_item_id, type, qty_change)
       VALUES ($1, $2, 'purchase', -1)`,
      [R, I_LEGACY],
      "23514"
    );
    const adjustment = await client.query(
      `INSERT INTO inventory_transactions (restaurant_id, inventory_item_id, type, qty_change, branch_id)
       VALUES ($1, $2, 'adjustment', -2, $3) RETURNING qty_change`,
      [R, I_LEGACY, B1]
    );
    expect(Number(adjustment.rows[0].qty_change)).toBe(-2);
  });

  it("stores count sheets with automatic book/actual difference", async () => {
    const header = await client.query(
      `INSERT INTO inventory_counts (restaurant_id, branch_id, count_date, status)
       VALUES ($1, $2, '2026-12-15', 'draft') RETURNING id`,
      [R, B1]
    );
    const countId = header.rows[0].id;
    const line = await client.query(
      `INSERT INTO inventory_count_items (count_id, inventory_item_id, unit, book_quantity, actual_quantity)
       VALUES ($1, $2, 'kg', 12.5, NULL) RETURNING id, difference`,
      [countId, I_LEGACY]
    );
    expect(line.rows[0].difference).toBeNull();

    const updated = await client.query(
      "UPDATE inventory_count_items SET actual_quantity = 10.5 WHERE id = $1 RETURNING difference",
      [line.rows[0].id]
    );
    expect(Number(updated.rows[0].difference)).toBe(-2);

    await expectDbError(
      `INSERT INTO inventory_counts (restaurant_id, branch_id, status) VALUES ($1, $2, 'posted')`,
      [R, B1],
      "23514"
    );
  });

  it("keeps item total and branch stock in sync in both directions", async () => {
    await client.query(
      "UPDATE inventory_stock SET quantity = 20 WHERE inventory_item_id = $1 AND branch_id = $2",
      [I_LEGACY, B1]
    );
    let item = await client.query("SELECT quantity FROM inventory_items WHERE id = $1", [I_LEGACY]);
    expect(Number(item.rows[0].quantity)).toBe(20);

    await client.query("UPDATE inventory_items SET quantity = 18 WHERE id = $1", [I_LEGACY]);
    const stock = await client.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [I_LEGACY, B1]
    );
    expect(Number(stock.rows[0].quantity)).toBe(18);

    const newItem = "33333333-3333-3333-3333-333333333304";
    await client.query(
      `INSERT INTO inventory_items (id, restaurant_id, name, unit, quantity, min_quantity)
       VALUES ($1, $2, 'New Item', 'kg', 4, 0.5)`,
      [newItem, R]
    );
    const created = await client.query(
      `SELECT s.branch_id, s.quantity, s.min_quantity
         FROM inventory_stock s WHERE s.inventory_item_id = $1`,
      [newItem]
    );
    expect(created.rows).toHaveLength(1);
    expect(created.rows[0]).toMatchObject({ branch_id: B1, min_quantity: "0.500" });
    expect(Number(created.rows[0].quantity)).toBe(4);
  });

  it("reports low stock per branch in v_inventory_stock_alerts", async () => {
    await client.query(
      "UPDATE inventory_stock SET min_quantity = 10 WHERE inventory_item_id = $1 AND branch_id = $2",
      [I_BRANCH, B2]
    );
    const res = await client.query(
      `SELECT inventory_item_id, branch_id, branch_name, shortage
         FROM v_inventory_stock_alerts
        WHERE inventory_item_id = $1`,
      [I_BRANCH]
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].branch_id).toBe(B2);
    expect(res.rows[0].branch_name).toBe("Branch Two");
    expect(Number(res.rows[0].shortage)).toBe(3);
  });

  it("deducts an order from the order branch and restocks a refund to the same branch", async () => {
    await client.query(
      `INSERT INTO categories (id, restaurant_id, name) VALUES ($1, $2, 'Test Category')`,
      [CATEGORY, R]
    );
    await client.query(
      `INSERT INTO menu_items (id, restaurant_id, category_id, name, price)
       VALUES ($1, $2, $3, 'Test Dish', 10)`,
      [DISH, R, CATEGORY]
    );
    await client.query(
      `INSERT INTO inventory_usage (restaurant_id, menu_item_id, inventory_item_id, qty_per_unit)
       VALUES ($1, $2, $3, 2)`,
      [R, DISH, I_LEGACY]
    );
    await client.query(
      `INSERT INTO orders (id, restaurant_id, branch_id) VALUES ($1, $2, $3)`,
      [ORDER, R, B2]
    );
    await client.query(
      `INSERT INTO order_items (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty)
       VALUES ($1, $2, $3, 'Test Dish', 10, 1)`,
      [R, ORDER, DISH]
    );

    await client.query("UPDATE orders SET status = 'confirmed' WHERE id = $1", [ORDER]);

    const b2 = await client.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [I_LEGACY, B2]
    );
    expect(Number(b2.rows[0].quantity)).toBe(-2);
    const item = await client.query("SELECT quantity FROM inventory_items WHERE id = $1", [I_LEGACY]);
    expect(Number(item.rows[0].quantity)).toBe(16);

    const usage = await client.query(
      `SELECT branch_id, qty_change, qty_after FROM inventory_transactions
        WHERE order_id = $1 AND type = 'usage'`,
      [ORDER]
    );
    expect(usage.rows).toHaveLength(1);
    expect(usage.rows[0].branch_id).toBe(B2);
    expect(Number(usage.rows[0].qty_change)).toBe(-2);
    expect(Number(usage.rows[0].qty_after)).toBe(-2);

    const refund = await client.query(
      `INSERT INTO refunds
         (restaurant_id, order_id, amount, refund_method, reason_code, requested_by, restock)
       VALUES ($1, $2, 1, 'cash', 'quality', $3, TRUE)
       RETURNING id`,
      [R, ORDER, STAFF]
    );
    await client.query(
      `UPDATE refunds
          SET status = 'approved', approved_by = $1, approved_at = now()
        WHERE id = $2`,
      [STAFF, refund.rows[0].id]
    );

    const b2After = await client.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [I_LEGACY, B2]
    );
    expect(Number(b2After.rows[0].quantity)).toBe(0);
    const itemAfter = await client.query("SELECT quantity FROM inventory_items WHERE id = $1", [I_LEGACY]);
    expect(Number(itemAfter.rows[0].quantity)).toBe(18);

    const restock = await client.query(
      `SELECT branch_id, qty_change, qty_after FROM inventory_transactions
        WHERE refund_id = $1 AND type = 'refund_in'`,
      [refund.rows[0].id]
    );
    expect(restock.rows).toHaveLength(1);
    expect(restock.rows[0].branch_id).toBe(B2);
    expect(Number(restock.rows[0].qty_change)).toBe(2);
    expect(Number(restock.rows[0].qty_after)).toBe(0);
  });
});
