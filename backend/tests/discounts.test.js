"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let managerToken;
let cashierToken;
let managerId;
let cashierId;
let tableId;
let menuItemId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const loginAs = async (phone, password) => {
    const res = await request(app).post("/api/auth/login").send({ phone, password });
    if (res.status !== 200) throw new Error(`login failed for ${phone}`);
    return res.body;
  };

  const admin = await loginAs("0501111111", "Admin@1234");
  const manager = await loginAs("0502222222", "Admin@1234");
  const cashier = await loginAs("0503333333", "123456");

  token = admin.access_token;
  managerToken = manager.access_token;
  cashierToken = cashier.access_token;
  managerId = manager.user.id;
  cashierId = cashier.user.id;

  const t = await pool.query("SELECT id FROM tables WHERE id = 'e0000000-0000-0000-0000-000000000001'");
  tableId = t.rows[0].id;
  const m = await pool.query("SELECT id FROM menu_items WHERE id = 'c0000000-0000-0000-0000-000000000001'");
  menuItemId = m.rows[0].id;
});

afterAll(async () => {
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("discounts", () => {
  it("creates a discount", async () => {
    const res = await request(app)
      .post("/api/discounts")
      .set(auth())
      .send({ name: "Test Promo", type: "fixed", value: 5 });
    expect(res.status).toBe(201);
    expect(res.body.discount.id).toBeTruthy();
  });

  it("lists discounts", async () => {
    const res = await request(app).get("/api/discounts").set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.discounts)).toBe(true);
  });

  it("applies and removes a discount on an order", async () => {
    const orderRes = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }] });
    const orderId = orderRes.body.order.id;

    const dRes = await request(app)
      .post("/api/discounts")
      .set(auth())
      .send({ name: "Order Disc", type: "fixed", value: 2 });
    const discountId = dRes.body.discount.id;

    const apply = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(auth())
      .send({ discount_id: discountId, type: "fixed", amount: 2 });
    expect(apply.status).toBe(200);
    expect(apply.body.order).toBeTruthy();

    const rowId = apply.body.discount.id;
    const remove = await request(app)
      .delete(`/api/orders/${orderId}/discounts/${rowId}`)
      .set(auth());
    expect(remove.status).toBe(200);
  });
});

describe("discount ceilings and integrity", () => {
  const bearer = (value) => ({ Authorization: `Bearer ${value}` });

  async function orderOf(unitPrice) {
    const res = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: unitPrice }] });
    expect(res.status).toBe(201);
    return res.body.order.id;
  }

  it("refuses a manual discount with no reason", async () => {
    const orderId = await orderOf(50);
    const res = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(auth())
      .send({ type: "fixed", amount: 5 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("reason_required");
  });

  it("stops a cashier above the discount ceiling", async () => {
    const orderId = await orderOf(300);
    const res = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(bearer(cashierToken))
      .send({ type: "fixed", amount: 150, reason: "خصم كبير" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("discount_requires_approval");
  });

  it("lets a manager clear above the ceiling and records the approver", async () => {
    const orderId = await orderOf(300);
    const res = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(bearer(managerToken))
      .send({ type: "fixed", amount: 150, reason: "تعويض تأخير" });
    expect(res.status).toBe(200);
    expect(Number(res.body.discount.amount)).toBe(150);
    expect(res.body.discount.applied_by).toBe(managerId);
    expect(res.body.discount.approved_by).toBe(managerId);
  });

  it("lets a cashier apply a small discount without an approver", async () => {
    const orderId = await orderOf(60);
    const res = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(bearer(cashierToken))
      .send({ type: "fixed", amount: 10, reason: "عميل دائم" });
    expect(res.status).toBe(200);
    expect(res.body.discount.applied_by).toBe(cashierId);
    expect(res.body.discount.approved_by).toBeNull();
  });

  it("computes a percent code on the server instead of trusting the client", async () => {
    const created = await request(app)
      .post("/api/discounts")
      .set(auth())
      .send({ name: "عشرة بالمئة", type: "percent", value: 10 });
    expect(created.status).toBe(201);

    const orderId = await orderOf(100);
    const res = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(auth())
      .send({ discount_id: created.body.discount.id, type: "percent", amount: 90, reason: "كود" });
    expect(res.status).toBe(200);
    expect(Number(res.body.discount.amount)).toBe(10);
  });

  it("uses a fixed code's own value, not the amount the till sends", async () => {
    const created = await request(app)
      .post("/api/discounts")
      .set(auth())
      .send({ name: "خصم ثابت", type: "fixed", value: 5 });

    const orderId = await orderOf(100);
    const res = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(auth())
      .send({ discount_id: created.body.discount.id, type: "fixed", amount: 1, reason: "كود" });
    expect(res.status).toBe(200);
    expect(Number(res.body.discount.amount)).toBe(5);
  });

  it("honours a code's own approval threshold", async () => {
    const created = await request(app)
      .post("/api/discounts")
      .set(auth())
      .send({ name: "خصم محروس", type: "fixed", value: 50, requires_approval_over: 10 });

    const orderId = await orderOf(200);
    const res = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(bearer(cashierToken))
      .send({ discount_id: created.body.discount.id, reason: "كود" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("discount_requires_approval");
  });

  it("refuses a discount larger than what is left on the bill", async () => {
    const orderId = await orderOf(10);
    const res = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(bearer(managerToken))
      .send({ type: "fixed", amount: 50, reason: "خطأ إدخال" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("discount_exceeds_order");
  });

  it("ignores an applied_by sent by the client", async () => {
    const orderId = await orderOf(40);
    const res = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(bearer(cashierToken))
      .send({ type: "fixed", amount: 5, reason: "تسجيل باسم غيري", applied_by: managerId });
    expect(res.status).toBe(200);
    expect(res.body.discount.applied_by).toBe(cashierId);
  });
});