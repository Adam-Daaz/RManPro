"use strict";

/**
 * Cancellations report: cancelled lines are grouped by reason, production unit
 * and the staff member who cancelled them, inside the chosen period and branch.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let adminToken;
let cashierToken;
let adminName;
let menuItemId;
let branchA;
let branchB;

const auth = (t = adminToken) => ({ Authorization: `Bearer ${t}` });

async function newBranch(label) {
  const res = await request(app)
    .post("/api/branches")
    .set(auth())
    .send({ name: `CXL ${label} ${Date.now()}` });
  expect(res.status).toBe(201);
  return res.body.branch.id;
}

async function placeOrder(branchId, qty) {
  const res = await request(app)
    .post("/api/orders")
    .set(auth())
    .send({
      order_type: "takeaway",
      branch_id: branchId,
      items: [{ menu_item_id: menuItemId, quantity: qty, unit_price: 10 }],
    });
  expect(res.status).toBe(201);
  const orderId = res.body.order.id;
  const lines = await pool.query(
    "SELECT id FROM order_items WHERE order_id = $1 ORDER BY created_at",
    [orderId]
  );
  return { orderId, lines: lines.rows.map((r) => r.id) };
}

const cancelLine = (orderId, lineId, body) =>
  request(app)
    .post(`/api/orders/${orderId}/items/${lineId}/cancel`)
    .set(auth())
    .send({ source: "kds", disposition: "keep", ...body });

beforeAll(async () => {
  await pool.query("SELECT 1");
  const admin = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (admin.status !== 200) throw new Error("admin login failed");
  adminToken = admin.body.access_token;

  const cashier = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0503333333", password: "123456" });
  cashierToken = cashier.body.access_token;

  const me = await pool.query("SELECT name FROM staff WHERE phone = '0501111111'");
  adminName = me.rows[0].name;

  const m = await pool.query("SELECT id FROM menu_items WHERE id = 'c0000000-0000-0000-0000-000000000001'");
  menuItemId = m.rows[0].id;

  // Make sure the starter reasons exist before the cancellations use them.
  const reasons = await request(app).get("/api/cancel-reasons").set(auth());
  expect(reasons.status).toBe(200);

  branchA = await newBranch("A");
  branchB = await newBranch("B");

  const a = await placeOrder(branchA, 1);
  expect((await cancelLine(a.orderId, a.lines[0], { reason_code: "out_of_stock" })).status).toBe(200);

  const b = await placeOrder(branchA, 2);
  expect((await cancelLine(b.orderId, b.lines[0], { reason_code: "wrong_order" })).status).toBe(200);

  // A cancellation with no reason code still counts in the totals.
  const c = await placeOrder(branchA, 1);
  expect((await cancelLine(c.orderId, c.lines[0], { reason: "بدون كود" })).status).toBe(200);

  const d = await placeOrder(branchB, 1);
  expect((await cancelLine(d.orderId, d.lines[0], { reason_code: "other" })).status).toBe(200);
});

afterAll(async () => {
  await pool.query("DELETE FROM branches WHERE id = ANY($1::uuid[])", [[branchA, branchB]]);
  await pool.end();
});

describe("cancellations report", () => {
  it("groups cancelled lines by reason, unit and staff for one branch", async () => {
    const res = await request(app)
      .get(`/api/reports/cancellations?period=today&branch_id=${branchA}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.summary.lines).toBe(3);
    expect(res.body.summary.qty).toBe(4);
    expect(res.body.summary.value).toBeGreaterThan(0);
    // The three groupings cover the same lines and the same money.
    const sumOf = (rows) => Math.round(rows.reduce((s, r) => s + r.value, 0) * 100) / 100;
    expect(sumOf(res.body.by_reason)).toBe(res.body.summary.value);
    expect(sumOf(res.body.by_unit)).toBe(res.body.summary.value);
    expect(sumOf(res.body.by_staff)).toBe(res.body.summary.value);

    const reasons = new Map(res.body.by_reason.map((r) => [r.code, r]));
    expect(reasons.get("out_of_stock").lines).toBe(1);
    expect(reasons.get("wrong_order").lines).toBe(1);
    expect(reasons.get("out_of_stock").name).toBe("نفدت الكمية");

    const none = res.body.by_reason.find((r) => r.code === null);
    expect(none.lines).toBe(1);

    expect(res.body.by_staff).toHaveLength(1);
    expect(res.body.by_staff[0].name).toBe(adminName);
    expect(res.body.by_staff[0].lines).toBe(3);

    const unitLines = res.body.by_unit.reduce((s, u) => s + u.lines, 0);
    expect(unitLines).toBe(3);
  });

  it("keeps the other branch out and follows the branch filter", async () => {
    const res = await request(app)
      .get(`/api/reports/cancellations?period=today&branch_id=${branchB}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.summary.lines).toBe(1);
    expect(res.body.by_reason.map((r) => r.code)).toEqual(["other"]);
  });

  it("rejects a branch from another restaurant", async () => {
    const res = await request(app)
      .get("/api/reports/cancellations?period=today&branch_id=00000000-0000-0000-0000-000000000000")
      .set(auth());
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("is closed to cashiers", async () => {
    const res = await request(app).get("/api/reports/cancellations").set(auth(cashierToken));
    expect(res.status).toBe(403);
  });

  it("exports the reason, unit and staff rows as CSV", async () => {
    const res = await request(app)
      .get(`/api/reports/export?report=cancellations&period=today&branch_id=${branchA}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.headers["content-disposition"]).toContain("cancellations.csv");

    const lines = res.text.trim().split("\n");
    expect(lines[0]).toBe("grouping,name,lines,qty,value");
    const rows = lines.slice(1).map((line) => line.split(","));
    const group = (name) => rows.filter((row) => row[0] === name);

    const reasons = group("reason");
    expect(reasons).toHaveLength(3);
    expect(reasons.map((r) => r[1])).toEqual(
      expect.arrayContaining(["نفدت الكمية", "طلب خاطئ", "بدون سبب محدد"])
    );

    const units = group("unit");
    expect(units).toHaveLength(1);
    expect(units[0][1]).not.toBe("");
    expect(Number(units[0][2])).toBe(3);

    const staff = group("staff");
    expect(staff).toHaveLength(1);
    expect(staff[0][1]).toBe(adminName);
    expect(Number(staff[0][2])).toBe(3);
    expect(Number(staff[0][4])).toBe(Number(units[0][4]));
    expect(Number(staff[0][4])).toBeGreaterThan(0);
  });
});
