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
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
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

describe("offline checkout replay", () => {
  it("replays a queued checkout idempotently and frees the table", async () => {
    const key = "offline-replay-" + Date.now();
    const items = [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }];

    // First replay (reconnect): create order + pay + free table.
    const create1 = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ table_id: tableId, items, idempotency_key: key });
    expect(create1.status).toBe(201);
    const orderId = create1.body.order.id;
    expect(orderId).toBeTruthy();

    const pay1 = await request(app)
      .post(`/api/orders/${orderId}/payments`)
      .set(auth())
      .send({ amount: Number(create1.body.order.grand_total), payment_method: "cash", idempotency_key: key + "-pay" });
    expect([200, 201]).toContain(pay1.status);

    const freeRes = await request(app)
      .patch(`/api/tables/${tableId}`)
      .set(auth())
      .send({ status: "free" });
    expect(freeRes.status).toBe(200);

    // Second replay (duplicate): idempotent, no duplicate order/payment.
    const create2 = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ table_id: tableId, items, idempotency_key: key });
    expect(create2.status).toBe(200);
    expect(create2.body.order.id).toBe(orderId);
    expect(create2.body.message).toMatch(/idempotent/i);

    const pay2 = await request(app)
      .post(`/api/orders/${orderId}/payments`)
      .set(auth())
      .send({ amount: Number(create1.body.order.grand_total), payment_method: "cash", idempotency_key: key + "-pay" });
    expect(pay2.status).toBe(200);
    expect(pay2.body.message).toMatch(/idempotent/i);

    const payments = await pool.query(
      "SELECT COUNT(*)::int AS c FROM payments WHERE order_id = $1",
      [orderId]
    );
    expect(payments.rows[0].c).toBe(1);

    const table = await pool.query("SELECT status FROM tables WHERE id = $1", [tableId]);
    expect(table.rows[0].status).toBe("free");
  });
});
