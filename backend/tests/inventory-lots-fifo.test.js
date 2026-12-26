"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT_ID = "a0000000-0000-0000-0000-000000000001";

let token;
let branchA;
let branchB;

beforeAll(async () => {
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;

  // Own branches, so the test does not depend on what other suites leave behind.
  const tag = Date.now();
  const branches = await pool.query(
    `INSERT INTO branches (restaurant_id, name) VALUES ($1, $2), ($1, $3) RETURNING id`,
    [RESTAURANT_ID, `FIFO A ${tag}`, `FIFO B ${tag}`]
  );
  branchA = branches.rows[0].id;
  branchB = branches.rows[1].id;
});

afterAll(async () => {
  await pool.query("DELETE FROM branches WHERE id = ANY($1::uuid[])", [[branchA, branchB]]);
});

const auth = () => ({ Authorization: `Bearer ${token}` });

async function cleanupItem(itemId) {
  await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [itemId]);
  await pool.query("DELETE FROM inventory_lots WHERE inventory_item_id = $1", [itemId]);
  await pool.query("DELETE FROM inventory_stock WHERE inventory_item_id = $1", [itemId]);
  await pool.query("DELETE FROM inventory_items WHERE id = $1", [itemId]);
}

describe("inventory lots FIFO", () => {
  test("consumes earliest-expiring lot first", async () => {
    const item = await pool.query(
      `INSERT INTO inventory_items (restaurant_id, name, unit, quantity, min_quantity)
       VALUES ($1, 'FIFO Test', 'kg', 0, 0) RETURNING id`,
      [RESTAURANT_ID]
    );
    const itemId = item.rows[0].id;
    try {
      // Lot A: expires sooner (relative to today, so the test cannot rot)
      await pool.query("UPDATE inventory_items SET expiry_date = CURRENT_DATE + 1, batch_no = 'A' WHERE id = $1", [itemId]);
      const p1 = await request(app)
        .post("/api/inventory/transactions")
        .set(auth())
        .send({ inventory_item_id: itemId, type: "purchase", qty_change: 3, unit_cost: 1, branch_id: branchA });
      expect(p1.status).toBe(201);

      // Lot B: expires later
      await pool.query("UPDATE inventory_items SET expiry_date = CURRENT_DATE + 10, batch_no = 'B' WHERE id = $1", [itemId]);
      const p2 = await request(app)
        .post("/api/inventory/transactions")
        .set(auth())
        .send({ inventory_item_id: itemId, type: "purchase", qty_change: 5, unit_cost: 1, branch_id: branchA });
      expect(p2.status).toBe(201);

      const lotsBefore = await request(app)
        .get(`/api/inventory/lots?item_id=${itemId}&branch_id=${branchA}`)
        .set(auth());
      expect(lotsBefore.body.lots).toHaveLength(2);

      // consume 4 -> A (3) fully, B (1)
      const u = await request(app)
        .post("/api/inventory/transactions")
        .set(auth())
        .send({ inventory_item_id: itemId, type: "usage", qty_change: 4, branch_id: branchA });
      expect(u.status).toBe(201);

      const lotsAfter = await request(app)
        .get(`/api/inventory/lots?item_id=${itemId}&branch_id=${branchA}`)
        .set(auth());
      const byBatch = Object.fromEntries(
        lotsAfter.body.lots.map((l) => [l.batch_no, Number(l.remaining_qty)])
      );
      expect(byBatch.A || 0).toBe(0);
      expect(byBatch.B).toBe(4);
    } finally {
      await cleanupItem(itemId);
    }
  });

  test("preserves lot expiry and batch across a branch transfer", async () => {
    const item = await pool.query(
      `INSERT INTO inventory_items (restaurant_id, name, unit, quantity, min_quantity, expiry_date, batch_no)
       VALUES ($1, 'Transfer Lot Test', 'kg', 0, 0, CURRENT_DATE + 4, 'X') RETURNING id, to_char(expiry_date, 'YYYY-MM-DD') AS expiry_day`,
      [RESTAURANT_ID]
    );
    const itemId = item.rows[0].id;
    const expectedExpiry = item.rows[0].expiry_day;
    try {
      const p = await request(app)
        .post("/api/inventory/transactions")
        .set(auth())
        .send({ inventory_item_id: itemId, type: "purchase", qty_change: 4, unit_cost: 1, branch_id: branchA });
      expect(p.status).toBe(201);

      const tr = await request(app)
        .post("/api/inventory/transfers")
        .set(auth())
        .send({
          from_branch_id: branchA,
          to_branch_id: branchB,
          status: "draft",
          items: [{ inventory_item_id: itemId, quantity: 4 }],
        });
      expect(tr.status).toBe(201);
      const tid = tr.body.transfer.id;

      const recv = await request(app)
        .post(`/api/inventory/transfers/${tid}/receive`)
        .set(auth())
        .send({});
      expect(recv.status).toBe(200);

      const lots = await request(app)
        .get(`/api/inventory/lots?item_id=${itemId}&branch_id=${branchB}`)
        .set(auth());
      expect(lots.body.lots).toHaveLength(1);
      expect(lots.body.lots[0].batch_no).toBe("X");
      expect(String(lots.body.lots[0].expiry_date).slice(0, 10)).toBe(expectedExpiry);
      expect(Number(lots.body.lots[0].remaining_qty)).toBe(4);

      // cleanup transfer row
      await pool.query("DELETE FROM inventory_transfer_items WHERE transfer_id = $1", [tid]);
      await pool.query("DELETE FROM inventory_transfers WHERE id = $1", [tid]);
    } finally {
      await cleanupItem(itemId);
    }
  });

  test("wastes expired lots and zeroes their remaining quantity", async () => {
    const item = await pool.query(
      `INSERT INTO inventory_items (restaurant_id, name, unit, quantity, min_quantity, expiry_date, batch_no)
       VALUES ($1, 'Expire Test', 'kg', 0, 0, '2020-01-01', 'E') RETURNING id`,
      [RESTAURANT_ID]
    );
    const itemId = item.rows[0].id;
    try {
      const p = await request(app)
        .post("/api/inventory/transactions")
        .set(auth())
        .send({ inventory_item_id: itemId, type: "purchase", qty_change: 2, unit_cost: 1, branch_id: branchA });
      expect(p.status).toBe(201);

      const exp = await request(app)
        .post("/api/inventory/expire")
        .set(auth())
        .send({ branch_id: branchA });
      expect(exp.status).toBe(200);
      expect(exp.body.expired_lots).toBeGreaterThanOrEqual(1);

      const lots = await request(app)
        .get(`/api/inventory/lots?item_id=${itemId}&branch_id=${branchA}`)
        .set(auth());
      const remaining = lots.body.lots.reduce((s, l) => s + Number(l.remaining_qty), 0);
      expect(remaining).toBe(0);
    } finally {
      await cleanupItem(itemId);
    }
  });
});
