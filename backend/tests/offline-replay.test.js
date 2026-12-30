"use strict";

const request = require("supertest");
const bcrypt = require("bcryptjs");
const { randomUUID } = require("crypto");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const OfflineQueue = require("../../frontend/js/offline-queue.js");

function makeStorage() {
  const store = {};
  return {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
    clear: () => { for (const k in store) delete store[k]; },
  };
}

let token;
let tableId;
let menuItemId;
let restaurantId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
  restaurantId = login.body.user.restaurant_id;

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

describe("offline sale survives a restaurant switch", () => {
  const makeBatchProcessor = (bearer) => async (entries) => {
    const res = await request(app)
      .post("/api/sync/orders")
      .set({ Authorization: `Bearer ${bearer}` })
      .send({
        batch_id: randomUUID(),
        orders: entries.map((entry) => ({
          client_uuid: entry.payload.clientUuid,
          order_type: entry.payload.orderType || "takeaway",
          items: (entry.payload.orderItems || []).map((it) => ({
            menu_item_id: it.id,
            quantity: it.quantity,
            unit_price: Number(it.price || 0),
            expected_unit_price: Number(it.price || 0),
          })),
        })),
      });
    if (res.status !== 200) throw new Error(`batch failed: ${res.status}`);
    return (res.body.results || []).map((r) =>
      r.status === "conflict"
        ? { client_uuid: r.client_uuid, ok: false, permanent: true, error: r.message }
        : { client_uuid: r.client_uuid, ok: true }
    );
  };

  it("keeps restaurant A's offline sale out of restaurant B and then uploads it to A", async () => {
    global.localStorage = makeStorage();
    const phoneB = "05" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
    const restB = await pool.query(
      `INSERT INTO restaurants (name, phone, tax_mode, tax_rate, service_charge_rate,
         delivery_fee_taxable, service_charge_taxable)
       VALUES ('مطعم ب للoffline', $1, 'inclusive', 0.15, 0, false, false) RETURNING id`,
      [phoneB]
    );
    const idB = restB.rows[0].id;
    const catB = await pool.query(
      "INSERT INTO categories (restaurant_id, name) VALUES ($1, 'ب') RETURNING id",
      [idB]
    );
    const itemB = await pool.query(
      "INSERT INTO menu_items (restaurant_id, category_id, name, price) VALUES ($1, $2, 'صنف ب', 25) RETURNING id",
      [idB, catB.rows[0].id]
    );
    const staffB = await pool.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at, is_active)
       VALUES ($1, 'مدير ب', $2, 'admin', $3, 3000, now(), TRUE) RETURNING id`,
      [idB, phoneB, await bcrypt.hash("Admin@1234", 10)]
    );
    const loginB = await request(app).post("/api/auth/login").send({ phone: phoneB, password: "Admin@1234" });
    expect(loginB.status).toBe(200);
    const tokenB = loginB.body.access_token;

    const saleA = randomUUID();
    const saleB = randomUUID();
    try {
      // Restaurant A offline: the sale is queued and tagged A.
      const qA = new OfflineQueue({ restaurantId });
      qA.enqueueCheckout({
        clientUuid: saleA,
        restaurantId,
        orderType: "takeaway",
        orderItems: [{ id: menuItemId, quantity: 1, price: 10 }],
        grandTotal: 10,
      });
      expect(qA.getPending()).toHaveLength(1);

      // The cashier logs in to restaurant B on the same device.
      const qB = new OfflineQueue({ restaurantId: idB });
      qB.setBatchProcessor(makeBatchProcessor(tokenB));
      expect(await qB.sync()).toEqual({ synced: 0, failed: 0 });
      const inB = await pool.query(
        "SELECT id FROM orders WHERE client_uuid = $1",
        [saleA]
      );
      expect(inB.rows).toHaveLength(0);
      // The sale is still queued, not deleted.
      expect(qB.getPending().map((e) => e.client_uuid)).toEqual([saleA]);

      // B's own offline sale syncs to B only.
      qB.enqueueCheckout({
        clientUuid: saleB,
        restaurantId: idB,
        orderType: "takeaway",
        orderItems: [{ id: itemB.rows[0].id, quantity: 1, price: 25 }],
        grandTotal: 25,
      });
      const resB = await qB.sync();
      expect(resB.synced).toBe(1);
      const orderB = await pool.query(
        "SELECT restaurant_id FROM orders WHERE client_uuid = $1",
        [saleB]
      );
      expect(orderB.rows).toHaveLength(1);
      expect(orderB.rows[0].restaurant_id).toBe(idB);
      // A's sale is still parked on the device, untouched.
      expect(qB.getPending().map((e) => e.client_uuid)).toEqual([saleA]);
      expect((await pool.query("SELECT id FROM orders WHERE client_uuid = $1", [saleA])).rows).toHaveLength(0);

      // Back on restaurant A: the sale uploads to A once.
      const qA2 = new OfflineQueue({ restaurantId });
      qA2.setBatchProcessor(makeBatchProcessor(token));
      expect((await qA2.sync()).synced).toBe(1);
      const orderA = await pool.query(
        "SELECT restaurant_id FROM orders WHERE client_uuid = $1",
        [saleA]
      );
      expect(orderA.rows).toHaveLength(1);
      expect(orderA.rows[0].restaurant_id).toBe(restaurantId);
      expect(qA2.getPending()).toHaveLength(0);
    } finally {
      for (const uuid of [saleA, saleB]) {
        await pool.query("DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE client_uuid = $1)", [uuid]);
        await pool.query("DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE client_uuid = $1)", [uuid]);
        await pool.query("DELETE FROM orders WHERE client_uuid = $1", [uuid]);
      }
      await pool.query("DELETE FROM menu_items WHERE restaurant_id = $1", [idB]);
      await pool.query("DELETE FROM categories WHERE restaurant_id = $1", [idB]);
      await pool.query("DELETE FROM staff WHERE id = $1", [staffB.rows[0].id]);
      await pool.query("DELETE FROM restaurants WHERE id = $1", [idB]);
    }
  });
});
