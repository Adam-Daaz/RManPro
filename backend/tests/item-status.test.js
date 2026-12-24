"use strict";

/**
 * Per-item readiness: each order line moves on its own, every unit can be ready
 * while the order stays open, and cancelling a line is not cancelling the order.
 * A cancelled line also chooses what happens to its stock: keep, return, waste,
 * or return only part of it.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const ADMIN_HASH = "$2b$10$z07s7V8PUuBwal5UzEU2BuFu/Ddsw1f6Q0JGth1bknch7NpNnxSpy";
const PASSWORD = "Admin@1234";

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const phone = () => "05" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");

async function makeTenant(label) {
  const r = await pool.query(
    `INSERT INTO restaurants (name, legal_name, vat_number, cr_number, phone, address,
                              timezone, tax_mode, tax_rate, service_charge_rate, is_active)
     VALUES ($1, $1, '3000000000000b91', '1010000009', '0110000009', 'الرياض',
             'Asia/Riyadh', 'inclusive', 0.15, 0, TRUE)
     RETURNING id`,
    [`مطعم بنود ${label}`]
  );
  const id = r.rows[0].id;
  const p = phone();
  await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at)
     VALUES ($1, $2, $3, 'admin', $4, 9000, '2025-01-01')`,
    [id, `مدير ${label}`, p, ADMIN_HASH]
  );
  const login = await request(app).post("/api/auth/login").send({ phone: p, password: PASSWORD });
  if (login.status !== 200) throw new Error(`login failed: ${login.status}`);
  const branch = await pool.query(
    "INSERT INTO branches (restaurant_id, name, is_default) VALUES ($1, 'الفرع الرئيسي', TRUE) RETURNING id",
    [id]
  );
  return { id, token: login.body.access_token, branchId: branch.rows[0].id };
}

let A;
let B;
let kitchen;
let bar;
let burger;
let juice;
let material;

async function stockOf() {
  const r = await pool.query(
    "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
    [material.id, A.branchId]
  );
  return r.rows.length ? Number(r.rows[0].quantity) : 0;
}

async function placeOrder(items) {
  const res = await request(app)
    .post("/api/orders")
    .set(auth(A.token))
    // The POS sends the price it showed the guest; without it the line is 0.
    .send({ order_type: "takeaway", items: items.map((it) => ({ unit_price: 20, ...it })) });
  expect(res.status).toBe(201);
  const orderId = res.body.order.id;
  const lines = (
    await pool.query(
      "SELECT id, name_snapshot, status FROM order_items WHERE order_id = $1 ORDER BY created_at",
      [orderId]
    )
  ).rows;
  return { id: orderId, lines };
}

const setOrderStatus = (orderId, status, extra = {}) =>
  request(app).patch(`/api/orders/${orderId}/status`).set(auth(A.token)).send({ status, ...extra });

const setLineStatus = (orderId, lineId, status, extra = {}) =>
  request(app)
    .patch(`/api/orders/${orderId}/items/${lineId}/status`)
    .set(auth(A.token))
    .send({ status, source: "kds", ...extra });

const cancelLine = (orderId, lineId, body = {}) =>
  request(app)
    .post(`/api/orders/${orderId}/items/${lineId}/cancel`)
    .set(auth(A.token))
    .send(body);

beforeAll(async () => {
  await pool.query("SELECT 1");
  A = await makeTenant("أ");
  B = await makeTenant("ب");

  const units = (await request(app).get("/api/production-units").set(auth(A.token))).body.units;
  kitchen = units.find((u) => u.station_kind === "kitchen");
  bar = units.find((u) => u.station_kind === "bar");
  await request(app).get("/api/production-units").set(auth(B.token));

  const catKitchen = await pool.query(
    "INSERT INTO categories (restaurant_id, name, station) VALUES ($1, 'مأكولات', 'kitchen') RETURNING id",
    [A.id]
  );
  const catBar = await pool.query(
    "INSERT INTO categories (restaurant_id, name, station) VALUES ($1, 'مشروبات', 'bar') RETURNING id",
    [A.id]
  );

  const mkItem = async (categoryId, name, unitId) => {
    const res = await request(app)
      .post("/api/menu/items")
      .set(auth(A.token))
      .send({ category_id: categoryId, name, price: 20, production_unit_id: unitId });
    expect(res.status).toBe(201);
    return res.body.item.id;
  };
  burger = await mkItem(catKitchen.rows[0].id, "برجر", kitchen.id);
  juice = await mkItem(catBar.rows[0].id, "عصير", bar.id);

  const mat = await request(app)
    .post("/api/inventory")
    .set(auth(A.token))
    .send({
      name: "لحم بنود " + Date.now(),
      unit: "g",
      quantity: 1000,
      unit_cost: 0.1,
      conversion_factor: 1,
      yield_pct: 100,
      branch_id: A.branchId,
    });
  expect(mat.status).toBe(201);
  material = mat.body.item;
  await pool.query(
    `INSERT INTO inventory_usage (restaurant_id, menu_item_id, inventory_item_id, qty_per_unit, group_type)
     VALUES ($1, $2, $3, 200, 'food')`,
    [A.id, burger, material.id]
  );
});

afterAll(async () => {
  await pool.end();
});

describe("per-line readiness", () => {
  it("moves one line on its own and writes its log and times", async () => {
    const { id, lines } = await placeOrder([{ menu_item_id: burger, quantity: 1 }]);
    const lineId = lines[0].id;

    expect((await setLineStatus(id, lineId, "preparing")).status).toBe(200);
    const ready = await setLineStatus(id, lineId, "ready");
    expect(ready.status).toBe(200);
    expect(ready.body.item.status).toBe("ready");
    expect(ready.body.item.ready_at).toBeTruthy();

    const line = await pool.query(
      "SELECT status, preparing_at, ready_at FROM order_items WHERE id = $1",
      [lineId]
    );
    expect(line.rows[0].status).toBe("ready");
    expect(line.rows[0].preparing_at).toBeTruthy();

    const log = await pool.query(
      "SELECT from_status, to_status FROM order_item_status_log WHERE order_item_id = $1 ORDER BY created_at",
      [lineId]
    );
    expect(log.rows.map((r) => `${r.from_status}->${r.to_status}`)).toEqual([
      "pending->preparing",
      "preparing->ready",
    ]);

    // The order itself did not move.
    const order = await pool.query("SELECT status FROM orders WHERE id = $1", [id]);
    expect(order.rows[0].status).toBe("pending");
  });

  it("rejects a skipped step and another restaurant's line", async () => {
    const { id, lines } = await placeOrder([{ menu_item_id: burger, quantity: 1 }]);
    expect((await setLineStatus(id, lines[0].id, "served")).status).toBe(400);

    const foreign = await request(app)
      .patch(`/api/orders/${id}/items/${lines[0].id}/status`)
      .set(auth(B.token))
      .send({ status: "preparing" });
    expect(foreign.status).toBe(404);
  });

  it("marks every open line of one unit ready in one call", async () => {
    const { id } = await placeOrder([
      { menu_item_id: burger, quantity: 1 },
      { menu_item_id: burger, quantity: 2 },
      { menu_item_id: juice, quantity: 1 },
    ]);
    const res = await request(app)
      .patch(`/api/orders/${id}/items/status`)
      .set(auth(A.token))
      .send({ status: "ready", production_unit_id: kitchen.id, source: "kds" });
    expect(res.status).toBe(200);
    expect(res.body.updated).toBe(2);

    const rows = await pool.query(
      "SELECT mi.name, oi.status FROM order_items oi JOIN menu_items mi ON mi.id = oi.menu_item_id WHERE oi.order_id = $1",
      [id]
    );
    expect(rows.rows.filter((r) => r.name === "برجر").map((r) => r.status)).toEqual(["ready", "ready"]);
    expect(rows.rows.find((r) => r.name === "عصير").status).toBe("pending");

    const list = await request(app).get("/api/orders").set(auth(A.token));
    const order = list.body.orders.find((o) => o.id === id);
    const unit = order.units.find((u) => u.unit_id === kitchen.id);
    expect(unit.ready).toBe(2);
    expect(unit.pending).toBe(0);
  });
});

describe("cancelling a line", () => {
  it("before confirm changes no stock", async () => {
    const before = await stockOf();
    const { id, lines } = await placeOrder([{ menu_item_id: burger, quantity: 1 }]);
    const res = await cancelLine(id, lines[0].id, { disposition: "return", reason: "طلب خاطئ" });
    expect(res.status).toBe(200);
    expect(await stockOf()).toBe(before);
    expect((await setOrderStatus(id, "confirmed")).status).toBe(200);
    // The cancelled line was not deducted either.
    expect(await stockOf()).toBe(before);
  });

  it("after confirm returns all materials", async () => {
    const before = await stockOf();
    const { id, lines } = await placeOrder([{ menu_item_id: burger, quantity: 2 }]);
    expect((await setOrderStatus(id, "confirmed")).status).toBe(200);
    expect(await stockOf()).toBe(before - 400);

    const res = await cancelLine(id, lines[0].id, { disposition: "return", reason: "انتهى" });
    expect(res.status).toBe(200);
    expect(await stockOf()).toBe(before);

    const tx = await pool.query(
      "SELECT type, qty_change FROM inventory_transactions WHERE order_id = $1 AND note LIKE 'item cancel%' ORDER BY id",
      [id]
    );
    expect(tx.rows).toEqual([{ type: "refund_in", qty_change: "400.000" }]);
  });

  it("counts the materials as waste and keeps stock down", async () => {
    const before = await stockOf();
    const { id, lines } = await placeOrder([{ menu_item_id: burger, quantity: 1 }]);
    expect((await setOrderStatus(id, "confirmed")).status).toBe(200);
    expect(await stockOf()).toBe(before - 200);

    const res = await cancelLine(id, lines[0].id, { disposition: "waste", reason: "احترق" });
    expect(res.status).toBe(200);
    expect(await stockOf()).toBe(before - 200);

    // The waste is informational: qty_change stays 0 so the ledger sums to the
    // real stock change, and the quantity is on informational_qty.
    const waste = await pool.query(
      "SELECT qty_change, informational_qty FROM inventory_transactions WHERE order_id = $1 AND type = 'cancel_waste'",
      [id]
    );
    expect(Number(waste.rows[0].qty_change)).toBe(0);
    expect(Number(waste.rows[0].informational_qty)).toBe(200);
  });

  it("returns part of the line and wastes the rest", async () => {
    const { id, lines } = await placeOrder([{ menu_item_id: burger, quantity: 2 }]);
    // The stock of earlier tests stays where they left it: take the baseline now.
    const before = await stockOf();
    expect((await setOrderStatus(id, "confirmed")).status).toBe(200);
    expect(await stockOf()).toBe(before - 400);

    const res = await cancelLine(id, lines[0].id, {
      disposition: "return",
      returned_qty: 1,
      reason: "واحد فقط رجع",
    });
    expect(res.status).toBe(200);
    expect(await stockOf()).toBe(before - 200);

    // The waste is informational: qty_change stays 0 so the ledger sums to the
    // real stock change, and the quantity is on informational_qty.
    const waste = await pool.query(
      "SELECT qty_change, informational_qty FROM inventory_transactions WHERE order_id = $1 AND type = 'cancel_waste'",
      [id]
    );
    expect(Number(waste.rows[0].qty_change)).toBe(0);
    expect(Number(waste.rows[0].informational_qty)).toBe(200);
  });

  it("takes the cancelled line out of the bill and keeps the scope apart", async () => {
    const { id, lines } = await placeOrder([
      { menu_item_id: burger, quantity: 1 },
      { menu_item_id: juice, quantity: 2 },
    ]);
    const before = await pool.query("SELECT grand_total FROM orders WHERE id = $1", [id]);
    expect(Number(before.rows[0].grand_total)).toBeGreaterThan(0);

    const res = await cancelLine(id, lines[0].id, { disposition: "keep" });
    expect(res.status).toBe(200);
    expect(Number(res.body.order.grand_total)).toBe(40); // juice only: 2 × 20

    const line = await pool.query("SELECT cancel_scope, status FROM order_items WHERE id = $1", [lines[0].id]);
    expect(line.rows[0]).toEqual({ cancel_scope: "item", status: "cancelled" });

    const order = await pool.query("SELECT status FROM orders WHERE id = $1", [id]);
    expect(order.rows[0].status).toBe("pending");
  });

  it("refuses to touch a paid order", async () => {
    const { id, lines } = await placeOrder([{ menu_item_id: burger, quantity: 1 }]);
    await pool.query("UPDATE orders SET payment_status = 'paid' WHERE id = $1", [id]);
    expect((await setLineStatus(id, lines[0].id, "preparing")).status).toBe(409);
    expect((await cancelLine(id, lines[0].id, { disposition: "return" })).status).toBe(409);
  });
});

describe("cancelling the whole order", () => {
  it("closes the remaining lines with scope order and returns stock", async () => {
    const before = await stockOf();
    const { id } = await placeOrder([
      { menu_item_id: burger, quantity: 1 },
      { menu_item_id: juice, quantity: 1 },
    ]);
    expect((await setOrderStatus(id, "confirmed")).status).toBe(200);
    expect(await stockOf()).toBe(before - 200);

    const res = await setOrderStatus(id, "cancelled", { disposition: "return", reason: "الزبون غادر" });
    expect(res.status).toBe(200);
    expect(await stockOf()).toBe(before);

    const lines = await pool.query(
      "SELECT status, cancel_scope FROM order_items WHERE order_id = $1",
      [id]
    );
    expect(lines.rows.every((r) => r.status === "cancelled" && r.cancel_scope === "order")).toBe(true);

    const total = await pool.query("SELECT grand_total FROM orders WHERE id = $1", [id]);
    expect(Number(total.rows[0].grand_total)).toBe(0);
  });
});

describe("kitchen performance per unit", () => {
  it("groups finished lines by their unit", async () => {
    const { id, lines } = await placeOrder([
      { menu_item_id: burger, quantity: 1 },
      { menu_item_id: juice, quantity: 1 },
    ]);
    expect((await setOrderStatus(id, "confirmed")).status).toBe(200);
    for (const line of lines) {
      expect((await setLineStatus(id, line.id, "preparing")).status).toBe(200);
      expect((await setLineStatus(id, line.id, "ready")).status).toBe(200);
    }

    const res = await request(app)
      .get(`/api/reports/kitchen-performance?period=today&branch_id=${A.branchId}`)
      .set(auth(A.token));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.units)).toBe(true);
    const ids = res.body.units.map((u) => u.id);
    expect(ids).toContain(kitchen.id);
    expect(ids).toContain(bar.id);
  });
});

describe("purging the order logs", () => {
  it("blocks a plain delete and allows one explicit purge", async () => {
    const { id, lines } = await placeOrder([{ menu_item_id: burger, quantity: 1 }]);
    expect((await setLineStatus(id, lines[0].id, "preparing")).status).toBe(200);

    // The cascade from order_items reaches the line log, so the guard holds.
    await expect(
      pool.query("DELETE FROM order_items WHERE order_id = $1", [id])
    ).rejects.toThrow(/order_item_status_log is append-only/);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL rman.allow_log_purge = 'on'");
      await client.query("DELETE FROM order_items WHERE order_id = $1", [id]);
      await client.query("DELETE FROM order_status_log WHERE order_id = $1", [id]);
      await client.query("DELETE FROM orders WHERE id = $1", [id]);
      await client.query("COMMIT");
    } finally {
      client.release();
    }

    const left = await pool.query(
      "SELECT (SELECT count(*) FROM orders WHERE id = $1) o,\n              (SELECT count(*) FROM order_item_status_log WHERE order_id = $1) l",
      [id]
    );
    expect(Number(left.rows[0].o)).toBe(0);
    expect(Number(left.rows[0].l)).toBe(0);

    // The flag was SET LOCAL, so the next statement is guarded again.
    const other = await placeOrder([{ menu_item_id: burger, quantity: 1 }]);
    expect((await setLineStatus(other.id, other.lines[0].id, "preparing")).status).toBe(200);
    await expect(
      pool.query("DELETE FROM order_items WHERE order_id = $1", [other.id])
    ).rejects.toThrow(/append-only/);
  });
});

describe("explicit disposition after confirmation", () => {
  it("refuses a cancel without return or waste once the stock is out", async () => {
    const { id, lines } = await placeOrder([{ menu_item_id: burger, quantity: 1 }]);
    expect((await setOrderStatus(id, "confirmed")).status).toBe(200);
    const stock = await stockOf();

    const missing = await cancelLine(id, lines[0].id, { reason: "بلا اختيار" });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe("disposition_required");

    const keep = await cancelLine(id, lines[0].id, { disposition: "keep" });
    expect(keep.status).toBe(400);
    expect(keep.body.error.code).toBe("disposition_required");

    // Nothing moved: the line is still open and the stock is as confirmed.
    const line = await pool.query("SELECT status FROM order_items WHERE id = $1", [lines[0].id]);
    expect(line.rows[0].status).not.toBe("cancelled");
    expect(await stockOf()).toBe(stock);
  });

  it("applies the same rule to a whole-order cancel", async () => {
    const { id } = await placeOrder([{ menu_item_id: burger, quantity: 1 }]);
    expect((await setOrderStatus(id, "confirmed")).status).toBe(200);

    const missing = await setOrderStatus(id, "cancelled");
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe("disposition_required");

    const keep = await setOrderStatus(id, "cancelled", { disposition: "keep" });
    expect(keep.status).toBe(400);

    const order = await pool.query("SELECT status FROM orders WHERE id = $1", [id]);
    expect(order.rows[0].status).toBe("confirmed");

    expect((await setOrderStatus(id, "cancelled", { disposition: "return" })).status).toBe(200);
  });

  it("lets a system source keep the stock with an explicit keep", async () => {
    const { id } = await placeOrder([{ menu_item_id: burger, quantity: 1 }]);
    expect((await setOrderStatus(id, "confirmed")).status).toBe(200);
    const stock = await stockOf();

    const res = await setOrderStatus(id, "cancelled", { source: "system", disposition: "keep" });
    expect(res.status).toBe(200);
    // A known gap: an automatic cancel has nobody to ask, so it keeps the stock.
    expect(await stockOf()).toBe(stock);
  });
});

describe("line transition table", () => {
  // The same table that docs/PROJECT_GUIDE.md §16.2.1 lists.
  const ALLOWED = [
    ["pending", "preparing"],
    ["pending", "ready"],
    ["preparing", "ready"],
    ["ready", "served"],
    ["ready", "preparing"],
    ["served", "preparing"],
  ];
  const REFUSED = [
    ["pending", "served"],
    ["preparing", "pending"],
    ["preparing", "served"],
    ["ready", "pending"],
    ["served", "pending"],
    ["served", "ready"],
  ];

  async function lineIn(status) {
    const { id, lines } = await placeOrder([{ menu_item_id: burger, quantity: 1 }]);
    const lineId = lines[0].id;
    const steps = { pending: [], preparing: ["preparing"], ready: ["preparing", "ready"], served: ["preparing", "ready", "served"] };
    for (const step of steps[status]) {
      expect((await setLineStatus(id, lineId, step)).status).toBe(200);
    }
    return { id, lineId };
  }

  it.each(ALLOWED)("allows a line to move from %s to %s", async (from, to) => {
    const { id, lineId } = await lineIn(from);
    expect((await setLineStatus(id, lineId, to)).status).toBe(200);
  });

  it.each(REFUSED)("refuses a line to move from %s to %s", async (from, to) => {
    const { id, lineId } = await lineIn(from);
    const res = await setLineStatus(id, lineId, to);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("keeps a cancelled line final", async () => {
    const { id, lines } = await placeOrder([{ menu_item_id: burger, quantity: 1 }]);
    expect((await cancelLine(id, lines[0].id, { disposition: "return" })).status).toBe(200);
    expect((await setLineStatus(id, lines[0].id, "preparing")).status).toBe(400);
  });
});
