"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;
const {
  seedLeakTenants,
  cleanupLeakTenants,
  IDS,
  PHONES,
} = require("./helpers/seed-tenant");

jest.setTimeout(120000);

const auth = (token) => ({ Authorization: `Bearer ${token}` });

let tokenA;
let tokenB;
let orderId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  await seedLeakTenants();

  const loginA = await request(app)
    .post("/api/auth/login")
    .send({ phone: PHONES.aAdmin, password: "Password@1234" });
  if (loginA.status !== 200) throw new Error(`tenant A login failed: ${loginA.status}`);
  tokenA = loginA.body.access_token;

  const loginB = await request(app)
    .post("/api/auth/login")
    .send({ phone: PHONES.bAdmin, password: "Password@1234" });
  if (loginB.status !== 200) throw new Error(`tenant B login failed: ${loginB.status}`);
  tokenB = loginB.body.access_token;

  // Make sure tenant A has an open shift so order creation is allowed.
  const cur = await request(app).get("/api/shifts/current").set(auth(tokenA));
  if (!cur.body || !cur.body.shift) {
    await request(app).post("/api/shifts/open").set(auth(tokenA)).send({ opening_cash: 100 });
  }

  const create = await request(app)
    .post("/api/orders")
    .set(auth(tokenA))
    .send({
      order_type: "takeaway",
      items: [{ menu_item_id: IDS.a.menuItem, quantity: 1, unit_price: 10 }],
    });
  if (create.status !== 201) throw new Error(`order create failed: ${create.status} ${JSON.stringify(create.body)}`);
  orderId = create.body.order.id;
}, 60000);

afterAll(async () => {
  await cleanupLeakTenants();
  await pool.end();
});

describe("cross-tenant order access (end to end)", () => {
  it("tenant B sees no status history for tenant A's order", async () => {
    const res = await request(app).get(`/api/orders/${orderId}/status-history`).set(auth(tokenB));
    expect(res.status).toBe(200);
    expect(res.body.history).toEqual([]);
  });

  it("tenant A's order is absent from tenant B's order list", async () => {
    const res = await request(app).get("/api/orders").set(auth(tokenB));
    expect(res.status).toBe(200);
    const ids = (res.body.orders || []).map((o) => o.id);
    expect(ids).not.toContain(orderId);
  });

  it("tenant B cannot change tenant A's order status", async () => {
    const res = await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set(auth(tokenB))
      .send({ status: "confirmed", source: "pos" });
    expect([400, 403, 404]).toContain(res.status);
  });

  it("tenant B cannot pay tenant A's order", async () => {
    const res = await request(app)
      .post(`/api/orders/${orderId}/payments`)
      .set(auth(tokenB))
      .send({ amount: 10, payment_method: "cash" });
    expect([400, 403, 404]).toContain(res.status);
  });

  it("tenant A can still see its own order in its list", async () => {
    const res = await request(app).get("/api/orders").set(auth(tokenA));
    expect(res.status).toBe(200);
    const ids = (res.body.orders || []).map((o) => o.id);
    expect(ids).toContain(orderId);
  });

  it("tenant B cannot read tenant A's customer", async () => {
    const res = await request(app).get(`/api/customers/${IDS.a.customer}`).set(auth(tokenB));
    expect([400, 403, 404]).toContain(res.status);
  });

  it("tenant A can read its own customer", async () => {
    const res = await request(app).get(`/api/customers/${IDS.a.customer}`).set(auth(tokenA));
    expect(res.status).toBe(200);
  });
});
