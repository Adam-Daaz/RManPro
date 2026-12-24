"use strict";

/**
 * Cancel reasons: the restaurant owns a list of reason codes, the chef picks
 * one when cancelling a line, and a reason that needs a manager is refused for
 * every other role. The line stores the code beside the free-text note.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let adminToken;
let cashierToken;
let menuItemId;

const auth = (t) => ({ Authorization: `Bearer ${t}` });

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
  if (cashier.status !== 200) throw new Error("cashier login failed");
  cashierToken = cashier.body.access_token;

  const m = await pool.query("SELECT id FROM menu_items WHERE id = 'c0000000-0000-0000-0000-000000000001'");
  menuItemId = m.rows[0].id;
});

afterAll(async () => {
  await pool.end();
});

async function placeOrder() {
  const res = await request(app)
    .post("/api/orders")
    .set(auth(adminToken))
    .send({
      order_type: "takeaway",
      items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }],
    });
  expect(res.status).toBe(201);
  return res.body.order.id;
}

async function firstLine(orderId) {
  const r = await pool.query(
    "SELECT id, status FROM order_items WHERE order_id = $1 ORDER BY created_at LIMIT 1",
    [orderId]
  );
  return r.rows[0];
}

const cancelLine = (orderId, lineId, token, body) =>
  request(app)
    .post(`/api/orders/${orderId}/items/${lineId}/cancel`)
    .set(auth(token))
    .send({ source: "kds", disposition: "keep", ...body });

describe("cancel reasons", () => {
  it("creates the starter reasons the first time the list is asked for", async () => {
    const res = await request(app).get("/api/cancel-reasons").set(auth(cashierToken));
    expect(res.status).toBe(200);
    const codes = res.body.reasons.map((r) => r.code);
    expect(codes).toContain("customer_changed");
    expect(codes).toContain("other");
    const quality = res.body.reasons.find((r) => r.code === "quality");
    expect(quality.requires_manager).toBe(true);
  });

  it("lets a manager add, rename and deactivate a reason", async () => {
    const created = await request(app)
      .post("/api/cancel-reasons")
      .set(auth(adminToken))
      .send({ code: "test_wrong_table", name: "طاولة خاطئة", name_en: "Wrong table", sort_order: 20 });
    expect(created.status).toBe(201);
    const id = created.body.reason.id;

    const dup = await request(app)
      .post("/api/cancel-reasons")
      .set(auth(adminToken))
      .send({ code: "test_wrong_table", name: "مكرر" });
    expect(dup.status).toBe(409);

    const renamed = await request(app)
      .patch(`/api/cancel-reasons/${id}`)
      .set(auth(adminToken))
      .send({ name: "طاولة خطأ" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.reason.name).toBe("طاولة خطأ");

    // A cashier may read the list but not change it.
    const denied = await request(app)
      .post("/api/cancel-reasons")
      .set(auth(cashierToken))
      .send({ code: "test_cashier_try", name: "محاولة" });
    expect(denied.status).toBe(403);

    await request(app)
      .patch(`/api/cancel-reasons/${id}`)
      .set(auth(adminToken))
      .send({ is_active: false });
    const list = await request(app).get("/api/cancel-reasons").set(auth(adminToken));
    expect(list.body.reasons.find((r) => r.id === id)).toBeUndefined();

    await pool.query("DELETE FROM cancel_reasons WHERE id = $1", [id]);
  });

  it("adds a recall-only reason that stays out of the cancel picker", async () => {
    const created = await request(app)
      .post("/api/cancel-reasons")
      .set(auth(adminToken))
      .send({ code: "test_recall_only", name: "تأخر التقديم", name_en: "Served late", usage: "recall" });
    expect(created.status).toBe(201);
    expect(created.body.reason.usage).toBe("recall");
    const id = created.body.reason.id;

    const recallList = await request(app).get("/api/cancel-reasons?usage=recall").set(auth(adminToken));
    expect(recallList.body.reasons.map((r) => r.code)).toContain("test_recall_only");
    const cancelList = await request(app).get("/api/cancel-reasons?usage=cancel").set(auth(adminToken));
    expect(cancelList.body.reasons.map((r) => r.code)).not.toContain("test_recall_only");

    // Changing only the type moves it to the other dialog.
    const moved = await request(app)
      .patch(`/api/cancel-reasons/${id}`)
      .set(auth(adminToken))
      .send({ usage: "cancel" });
    expect(moved.status).toBe(200);
    expect(moved.body.reason.usage).toBe("cancel");

    await pool.query("DELETE FROM cancel_reasons WHERE id = $1", [id]);
  });

  it("stores the chosen reason code on the cancelled line", async () => {
    const orderId = await placeOrder();
    const line = await firstLine(orderId);

    const res = await cancelLine(orderId, line.id, cashierToken, {
      reason_code: "out_of_stock",
      reason: "خلص من أول أمس",
    });
    expect(res.status).toBe(200);

    const saved = await pool.query(
      "SELECT cancel_reason_code, cancel_reason, status FROM order_items WHERE id = $1",
      [line.id]
    );
    expect(saved.rows[0]).toEqual({
      cancel_reason_code: "out_of_stock",
      cancel_reason: "خلص من أول أمس",
      status: "cancelled",
    });

    const listed = await request(app).get(`/api/orders?status=all`).set(auth(adminToken));
    const order = (listed.body.orders || []).find((o) => o.id === orderId);
    if (order && order.items) {
      expect(order.items[0].cancel_reason_code).toBe("out_of_stock");
    }

    await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set(auth(adminToken))
      .send({ status: "cancelled" });
  });

  it("refuses a manager-only reason for a cashier and an unknown code for anyone", async () => {
    const orderId = await placeOrder();
    const line = await firstLine(orderId);

    const blocked = await cancelLine(orderId, line.id, cashierToken, { reason_code: "quality" });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("manager_required");

    const unknown = await cancelLine(orderId, line.id, adminToken, { reason_code: "no_such_reason" });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe("invalid_reason_code");

    // A manager may use it, and the line is still open for that.
    const allowed = await cancelLine(orderId, line.id, adminToken, { reason_code: "quality" });
    expect(allowed.status).toBe(200);

    await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set(auth(adminToken))
      .send({ status: "cancelled" });
  });
});

describe("preselected stock choice", () => {
  it("stores return or waste on a reason and clears it", async () => {
    const created = await request(app)
      .post("/api/cancel-reasons")
      .set(auth(adminToken))
      .send({ code: "test_kitchen_error", name: "خطأ في المطبخ", default_mode: "waste" });
    expect(created.status).toBe(201);
    expect(created.body.reason.default_mode).toBe("waste");
    const id = created.body.reason.id;

    const patched = await request(app)
      .patch(`/api/cancel-reasons/${id}`)
      .set(auth(adminToken))
      .send({ default_mode: "return" });
    expect(patched.status).toBe(200);
    expect(patched.body.reason.default_mode).toBe("return");

    // An empty value removes the preselection again.
    const cleared = await request(app)
      .patch(`/api/cancel-reasons/${id}`)
      .set(auth(adminToken))
      .send({ default_mode: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.reason.default_mode).toBeNull();

    const bad = await request(app)
      .patch(`/api/cancel-reasons/${id}`)
      .set(auth(adminToken))
      .send({ default_mode: "keep" });
    expect(bad.status).toBe(400);

    await pool.query("DELETE FROM cancel_reasons WHERE id = $1", [id]);
  });
});
