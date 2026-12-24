"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";

let adminToken;
let managerToken;
let cashierToken;
let cashierId;
let shiftId;
let orderId;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

const auditEntries = (token, query = "") =>
  request(app).get(`/api/audit${query}`).set(auth(token));

beforeAll(async () => {
  await pool.query("SELECT 1");
  adminToken = await login("0501111111", "Admin@1234");
  managerToken = await login("0502222222", "Admin@1234");

  // Own cashier so parallel files cannot reuse the shift or the phone.
  const admin = await pool.query("SELECT password_hash FROM staff WHERE phone = '0501111111'");
  const phone = "05" + String(Date.now()).slice(-8);
  const created = await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at, is_active)
     VALUES ($1, 'كاشير سجل التدقيق', $2, 'cashier', $3, 3000, now(), TRUE)
     RETURNING id`,
    [RESTAURANT, phone, admin.rows[0].password_hash]
  );
  cashierId = created.rows[0].id;
  cashierToken = await login(phone, "Admin@1234");

  const shift = await request(app)
    .post("/api/shifts/open")
    .set(auth(cashierToken))
    .send({ opening_cash: 500 });
  expect(shift.status).toBe(201);
  shiftId = shift.body.shift.id;

  const movement = await request(app)
    .post(`/api/shifts/${shiftId}/cash-movements`)
    .set(auth(cashierToken))
    .send({ kind: "paid_out", amount: 30, reason_code: "supplies" });
  expect(movement.status).toBe(201);

  // A minimal paid order, so the discount and refund paths have something real.
  const order = await pool.query(
    `INSERT INTO orders (restaurant_id, order_number, status, subtotal, grand_total, created_by, shift_id)
     VALUES ($1, $2, 'pending', 100, 100, $3, $4)
     RETURNING id`,
    [RESTAURANT, Number(String(Date.now()).slice(-9)), cashierId, shiftId]
  );
  orderId = order.rows[0].id;

  await pool.query(
    `INSERT INTO payments (restaurant_id, order_id, shift_id, method, amount, idempotency_key, status, received_by)
     VALUES ($1, $2, $3, 'cash', 100, $4, 'captured', $5)`,
    [RESTAURANT, orderId, shiftId, "audit-seed-" + Date.now(), cashierId]
  );

  const discount = await request(app)
    .post(`/api/orders/${orderId}/discounts`)
    .set(auth(cashierToken))
    .send({ amount: 10, reason: "craving" });
  expect(discount.status).toBe(200);

  const refund = await request(app)
    .post(`/api/orders/${orderId}/refund`)
    .set(auth(cashierToken))
    .send({ amount: 20, reason: "dish was cold", reason_code: "quality", refund_method: "cash" });
  expect(refund.status).toBe(201);
  expect(refund.body.refund.status).toBe("pending");

  const approved = await request(app)
    .patch(`/api/refunds/${refund.body.refund.id}/approve`)
    .set(auth(managerToken))
    .send({ approved: true });
  expect(approved.status).toBe(200);

  const closed = await request(app)
    .post(`/api/shifts/${shiftId}/close`)
    .set(auth(cashierToken))
    .send({ counted_cash: 450, difference_note: "count mismatch" });
  expect(closed.status).toBe(200);
});

afterAll(async () => {
  await pool.end();
});

describe("audit log", () => {
  it("records every sensitive action with its actor", async () => {
    const res = await auditEntries(adminToken);
    expect(res.status).toBe(200);
    const actions = res.body.entries.map((e) => e.action);
    for (const expected of [
      "shift.opened",
      "cash_movement.created",
      "discount.applied",
      "refund.created",
      "refund.approved",
      "shift.closed",
    ]) {
      expect(actions).toContain(expected);
    }

    const discount = res.body.entries.find((e) => e.action === "discount.applied");
    expect(discount.actor_id).toBe(cashierId);
    expect(discount.actor_name).toBe("كاشير سجل التدقيق");
    expect(discount.actor_role).toBe("cashier");
    expect(discount.entity_type).toBe("order_discount");
    expect(Number(discount.details.amount)).toBe(10);
    expect(discount.details.reason).toBe("craving");
  });

  it("snapshots the shift close figures, not just the fact of closing", async () => {
    const res = await auditEntries(adminToken, "?action=shift.closed&entity_id=" + shiftId);
    expect(res.status).toBe(200);
    expect(res.body.entries).toHaveLength(1);
    const details = res.body.entries[0].details;
    // 500 opening + 100 cash sale - 30 paid out - 20 cash refund = 550 expected.
    expect(Number(details.expected_cash)).toBe(550);
    expect(Number(details.cash_sales)).toBe(100);
    expect(Number(details.counted_cash)).toBe(450);
    expect(Number(details.difference)).toBe(-100);
    expect(Number(details.paid_out)).toBe(30);
    expect(Number(details.cash_refunds)).toBe(20);
  });

  it("keeps the refund request and its approval as separate entries", async () => {
    const created = await auditEntries(adminToken, "?action=refund.created");
    const approved = await auditEntries(adminToken, "?action=refund.approved");
    expect(created.body.entries.length).toBeGreaterThanOrEqual(1);
    expect(approved.body.entries.length).toBeGreaterThanOrEqual(1);
    expect(Number(created.body.entries[0].details.amount)).toBe(20);
    expect(created.body.entries[0].details.reason_code).toBe("quality");
    expect(approved.body.entries[0].actor_role).toBe("manager");
    expect(approved.body.entries[0].details.status).toBe("approved");
  });

  it("filters by action and entity", async () => {
    const byAction = await auditEntries(adminToken, "?action=cash_movement.created");
    expect(byAction.body.entries.every((e) => e.action === "cash_movement.created")).toBe(true);

    const byEntity = await auditEntries(adminToken, `?entity_type=shift&entity_id=${shiftId}`);
    const actions = byEntity.body.entries.map((e) => e.action);
    expect(actions).toContain("shift.opened");
    expect(actions).toContain("shift.closed");

    const capped = await auditEntries(adminToken, "?limit=1");
    expect(capped.body.entries).toHaveLength(1);
  });

  it("records a menu item price change with the old and the new value", async () => {
    const suffix = String(Date.now()).slice(-6);
    const category = await request(app)
      .post("/api/menu/categories")
      .set(auth(managerToken))
      .send({ name: `تدقيق أسعار ${suffix}`, station: "kitchen" });
    expect(category.status).toBe(201);

    const created = await request(app)
      .post("/api/menu/items")
      .set(auth(managerToken))
      .send({ category_id: category.body.category.id, name: `صنف تدقيق ${suffix}`, price: 12.5 });
    expect(created.status).toBe(201);
    const itemId = created.body.item.id;

    const repriced = await request(app)
      .patch(`/api/menu/items/${itemId}`)
      .set(auth(managerToken))
      .send({ price: 18 });
    expect(repriced.status).toBe(200);

    const res = await auditEntries(adminToken, `?action=menu_item.updated&entity_id=${itemId}`);
    expect(res.status).toBe(200);
    expect(res.body.entries).toHaveLength(1);

    const entry = res.body.entries[0];
    expect(entry.entity_type).toBe("menu_item");
    expect(entry.actor_role).toBe("manager");
    expect(entry.details.name).toBe(`صنف تدقيق ${suffix}`);
    expect(Number(entry.details.changes.price.before)).toBe(12.5);
    expect(Number(entry.details.changes.price.after)).toBe(18);
    // Only what moved: the name was not touched, so it is not in the diff.
    expect(entry.details.changes.name).toBeUndefined();

    // Saving the same price again is not a change, and must not bury the real one.
    const same = await request(app)
      .patch(`/api/menu/items/${itemId}`)
      .set(auth(managerToken))
      .send({ price: 18 });
    expect(same.status).toBe(200);
    const again = await auditEntries(adminToken, `?action=menu_item.updated&entity_id=${itemId}`);
    expect(again.body.entries).toHaveLength(1);
  });

  it("records a category rename and its deactivation", async () => {
    const suffix = String(Date.now()).slice(-6);
    const created = await request(app)
      .post("/api/menu/categories")
      .set(auth(managerToken))
      .send({ name: `فئة تدقيق ${suffix}` });
    expect(created.status).toBe(201);
    const categoryId = created.body.category.id;

    const renamed = await request(app)
      .patch(`/api/menu/categories/${categoryId}`)
      .set(auth(managerToken))
      .send({ name: `فئة معاد تسميتها ${suffix}` });
    expect(renamed.status).toBe(200);

    const update = await auditEntries(
      adminToken,
      `?action=category.updated&entity_id=${categoryId}`
    );
    expect(update.body.entries).toHaveLength(1);
    expect(update.body.entries[0].details.changes.name.before).toBe(`فئة تدقيق ${suffix}`);
    expect(update.body.entries[0].details.changes.name.after).toBe(`فئة معاد تسميتها ${suffix}`);

    const removed = await request(app)
      .delete(`/api/menu/categories/${categoryId}`)
      .set(auth(managerToken));
    expect(removed.status).toBe(200);

    const deactivated = await auditEntries(
      adminToken,
      `?action=category.deactivated&entity_id=${categoryId}`
    );
    expect(deactivated.body.entries).toHaveLength(1);
    expect(deactivated.body.entries[0].details.changes.is_active).toEqual({
      before: true,
      after: false,
    });
  });

  it("keeps the log away from cashiers", async () => {
    const res = await auditEntries(cashierToken);
    expect(res.status).toBe(403);
  });

  it("does not let one restaurant read another's log", async () => {
    const other = await pool.query(
      `INSERT INTO restaurants (name, phone, address)
       VALUES ('مطعم سجل آخر', '0555' || floor(random() * 1000000)::text, 'الرياض')
       RETURNING id`
    );
    const otherStaff = await pool.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, hired_at, is_active)
       SELECT $1, 'مدير آخر', $2, 'admin', password_hash, now(), TRUE
         FROM staff WHERE phone = '0501111111'
       RETURNING id`,
      [other.rows[0].id, "05" + String(Date.now() + 7).slice(-8)]
    );
    expect(otherStaff.rows).toHaveLength(1);

    const res = await auditEntries(adminToken);
    expect(res.body.entries.every((e) => e.actor_id !== otherStaff.rows[0].id)).toBe(true);
    // The restaurant filter is the token's, so the other restaurant's rows never appear.
    expect(res.body.entries.length).toBeGreaterThan(0);
  });
});
