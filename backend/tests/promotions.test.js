"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let tableId;
let menuItemId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app).post("/api/auth/login").send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;

  const t = await pool.query("SELECT id FROM tables WHERE id = 'e0000000-0000-0000-0000-000000000001'");
  tableId = t.rows[0].id;
  const m = await pool.query("SELECT id FROM menu_items WHERE id = 'c0000000-0000-0000-0000-000000000001'");
  menuItemId = m.rows[0].id;
});

afterAll(async () => {
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

// Every created promotion and order is removed by the tests that made it, so
// the shared test database does not drift between runs.
async function removePromotion(id) {
  await pool.query("DELETE FROM order_discounts WHERE discount_id = $1", [id]);
  await pool.query("DELETE FROM discounts WHERE id = $1", [id]);
}

describe("promotions", () => {
  it("creates, updates, and disables a promotion", async () => {
    const create = await request(app).post("/api/discounts").set(auth()).send({
      name: "Happy Hour",
      type: "percent",
      value: 15,
      auto_apply: true,
      promotion_kind: "happy_hour",
      days_of_week: [1, 2, 3],
      start_time: "15:00",
      end_time: "17:00",
    });
    expect(create.status).toBe(201);
    const id = create.body.discount.id;

    const upd = await request(app).patch(`/api/discounts/${id}`).set(auth()).send({ value: 20 });
    expect(upd.status).toBe(200);

    const del = await request(app).delete(`/api/discounts/${id}`).set(auth());
    expect([200, 204]).toContain(del.status);
  });

  it("lists every promotion field the manager screen edits", async () => {
    const create = await request(app).post("/api/discounts").set(auth()).send({
      name: "Late Night",
      type: "percent",
      value: 10,
      auto_apply: true,
      promotion_kind: "happy_hour",
      days_of_week: [4, 5],
      start_time: "22:00",
      end_time: "23:30",
      max_discount: 25,
    });
    expect(create.status).toBe(201);
    const id = create.body.discount.id;

    const list = await request(app).get("/api/discounts").set(auth());
    expect(list.status).toBe(200);
    const row = list.body.discounts.find((d) => d.id === id);
    expect(row).toBeDefined();
    expect(row.auto_apply).toBe(true);
    expect(row.promotion_kind).toBe("happy_hour");
    expect(row.days_of_week).toEqual([4, 5]);
    expect(String(row.start_time)).toMatch(/^22:00/);
    expect(String(row.end_time)).toMatch(/^23:30/);
    expect(Number(row.max_discount)).toBe(25);

    await removePromotion(id);
  });

  it("rejects a promotion it could never price", async () => {
    const noDays = await request(app).post("/api/discounts").set(auth()).send({
      name: "Broken hour",
      type: "percent",
      value: 10,
      auto_apply: true,
      promotion_kind: "happy_hour",
      start_time: "10:00",
      end_time: "11:00",
    });
    expect(noDays.status).toBe(400);
    expect(noDays.body.error.code).toBe("promotion_incomplete");

    const noTrigger = await request(app).post("/api/discounts").set(auth()).send({
      name: "Combo without item",
      type: "fixed",
      value: 5,
      auto_apply: true,
      promotion_kind: "combo",
    });
    expect(noTrigger.status).toBe(400);
    expect(noTrigger.body.error.code).toBe("promotion_incomplete");
  });

  it("auto-applies an eligible promotion to an order", async () => {
    const dRes = await request(app).post("/api/discounts").set(auth()).send({
      name: "AutoPromo", type: "percent", value: 5, auto_apply: true, promotion_kind: "auto",
    });
    const discountId = dRes.body.discount.id;

    const orderRes = await request(app).post("/api/orders").set(auth()).send({
      table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 20 }],
    });
    const orderId = orderRes.body.order.id;

    const apply = await request(app).post(`/api/orders/${orderId}/promotions/auto-apply`).set(auth());
    expect(apply.status).toBe(200);
    expect(apply.body.count).toBeGreaterThanOrEqual(1);
    // The till needs the totals the promotion produced, without a second call.
    expect(apply.body.order).toBeDefined();
    expect(Number(apply.body.order.discount_total)).toBeGreaterThan(0);

    // cleanup
    await pool.query("DELETE FROM order_discounts WHERE discount_id = $1", [discountId]);
    await pool.query("DELETE FROM discounts WHERE id = $1", [discountId]);
  });

  it("prices a cart before an order exists, so the till shows the real total", async () => {
    const dRes = await request(app).post("/api/discounts").set(auth()).send({
      name: "Preview 10%", type: "percent", value: 10, auto_apply: true, promotion_kind: "auto",
    });
    expect(dRes.status).toBe(201);
    const discountId = dRes.body.discount.id;

    const preview = await request(app)
      .post("/api/promotions/preview")
      .set(auth())
      .send({ items: [{ menu_item_id: menuItemId, quantity: 2, unit_price: 50 }] });
    expect(preview.status).toBe(200);
    expect(Number(preview.body.base_total)).toBe(100);
    // The database may hold other active promotions; this one must be in the
    // quote at its own 10% of the hundred.
    const mine = preview.body.promotions.find((promo) => promo.id === discountId);
    expect(Number(mine.amount)).toBe(10);
    expect(Number(preview.body.discount_total)).toBeGreaterThanOrEqual(10);

    await removePromotion(discountId);
  });

  it("prices a saved unpaid order before the cashier pays it", async () => {
    const dRes = await request(app).post("/api/discounts").set(auth()).send({
      name: "Saved order 10%", type: "percent", value: 10, auto_apply: true, promotion_kind: "auto",
    });
    expect(dRes.status).toBe(201);
    const discountId = dRes.body.discount.id;

    const orderRes = await request(app).post("/api/orders").set(auth()).send({
      table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 2, unit_price: 50 }],
    });
    expect(orderRes.status).toBe(201);
    const orderId = orderRes.body.order.id;
    expect(Number(orderRes.body.order.discount_total)).toBe(0);

    // No cart lines: the stored lines of the saved order are what gets priced.
    const preview = await request(app)
      .post("/api/promotions/preview")
      .set(auth())
      .send({ order_id: orderId });
    expect(preview.status).toBe(200);
    expect(Number(preview.body.base_total)).toBe(100);
    const mine = preview.body.promotions.find((promo) => promo.id === discountId);
    expect(Number(mine.amount)).toBe(10);

    // A promotion already applied must not be quoted a second time.
    await request(app).post(`/api/orders/${orderId}/promotions/auto-apply`).set(auth());
    const again = await request(app)
      .post("/api/promotions/preview")
      .set(auth())
      .send({ order_id: orderId });
    expect(again.status).toBe(200);
    const mineAgain = again.body.promotions.find((promo) => promo.id === discountId);
    expect(mineAgain).toBeUndefined();

    await pool.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId]);
    await removePromotion(discountId);
  });

  it("gives one free unit per bought set for a buy-one-get-one offer", async () => {
    const dRes = await request(app).post("/api/discounts").set(auth()).send({
      name: "BOGO bread",
      type: "fixed",
      value: 0,
      auto_apply: true,
      promotion_kind: "bogo",
      buy_qty: 2,
      get_qty: 1,
    });
    expect(dRes.status).toBe(201);
    const discountId = dRes.body.discount.id;

    const orderRes = await request(app).post("/api/orders").set(auth()).send({
      table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 4, unit_price: 20 }],
    });
    const orderId = orderRes.body.order.id;

    const apply = await request(app).post(`/api/orders/${orderId}/promotions/auto-apply`).set(auth());
    expect(apply.status).toBe(200);

    // Read this promotion's own row: the shared test database may hold other
    // active promotions, and the order total would then count them too.
    const row = await pool.query(
      "SELECT amount FROM order_discounts WHERE order_id = $1 AND discount_id = $2",
      [orderId, discountId]
    );
    // 4 bought with "buy 2 get 1" is two sets, so two units at 20 are free.
    expect(Number(row.rows[0].amount)).toBe(40);

    await pool.query("DELETE FROM order_discounts WHERE discount_id = $1", [discountId]);
    await pool.query("DELETE FROM discounts WHERE id = $1", [discountId]);
  });

  it("skips a happy hour outside its window", async () => {
    // A window that cannot contain "now": one minute long at 03:00.
    const dRes = await request(app).post("/api/discounts").set(auth()).send({
      name: "Closed hour",
      type: "percent",
      value: 50,
      auto_apply: true,
      promotion_kind: "happy_hour",
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_time: "03:00",
      end_time: "03:01",
    });
    expect(dRes.status).toBe(201);
    const discountId = dRes.body.discount.id;

    const orderRes = await request(app).post("/api/orders").set(auth()).send({
      table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 20 }],
    });
    const orderId = orderRes.body.order.id;

    const apply = await request(app).post(`/api/orders/${orderId}/promotions/auto-apply`).set(auth());
    expect(apply.status).toBe(200);
    expect(apply.body.applied).not.toContain(discountId);

    await removePromotion(discountId);
  });
});
