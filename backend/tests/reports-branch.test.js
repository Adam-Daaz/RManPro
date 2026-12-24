"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let tableId;
let menuItemId;
let branchA;
let branchB;
const orderIds = [];

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;

  const table = await pool.query("SELECT id FROM tables WHERE id = 'e0000000-0000-0000-0000-000000000001'");
  tableId = table.rows[0].id;
  const item = await pool.query("SELECT id FROM menu_items WHERE id = 'c0000000-0000-0000-0000-000000000001'");
  menuItemId = item.rows[0].id;

  const stamp = Date.now();
  const a = await request(app).post("/api/branches").set(auth()).send({ name: `Report A ${stamp}` });
  const b = await request(app).post("/api/branches").set(auth()).send({ name: `Report B ${stamp}` });
  expect(a.status).toBe(201);
  expect(b.status).toBe(201);
  branchA = a.body.branch.id;
  branchB = b.body.branch.id;
});

afterAll(async () => {
  // Deleting the branch only NULLs orders.branch_id; the orders themselves are
  // left alone because other suites share this database.
  await pool.query("DELETE FROM inventory_transactions WHERE branch_id = ANY($1::uuid[])", [[branchA, branchB]]);
  await pool.query("DELETE FROM branches WHERE id = ANY($1::uuid[])", [[branchA, branchB]]);
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

async function paidOrder(branchId) {
  const created = await request(app)
    .post("/api/orders")
    .set(auth())
    .send({
      table_id: tableId,
      branch_id: branchId,
      items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }],
    });
  expect(created.status).toBe(201);
  const order = created.body.order;
  orderIds.push(order.id);

  const paid = await request(app)
    .post(`/api/orders/${order.id}/payments`)
    .set(auth())
    .send({ amount: Number(order.grand_total), payment_method: "cash" });
  expect(paid.status).toBe(200);
  return order;
}

describe("branch-scoped reports", () => {
  it("counts only the requested branch in KPIs", async () => {
    const orderA = await paidOrder(branchA);
    await paidOrder(branchB);

    const onlyA = await request(app).get(`/api/reports/kpis?period=today&branch_id=${branchA}`).set(auth());
    expect(onlyA.status).toBe(200);
    expect(onlyA.body.kpis.orders_count).toBe(1);
    expect(Number(onlyA.body.kpis.invoiced)).toBe(Number(orderA.grand_total));
    expect(Number(onlyA.body.kpis.collected)).toBe(Number(orderA.grand_total));

    const onlyB = await request(app).get(`/api/reports/kpis?period=today&branch_id=${branchB}`).set(auth());
    expect(onlyB.status).toBe(200);
    expect(onlyB.body.kpis.orders_count).toBe(1);

    const both = await request(app).get("/api/reports/kpis?period=today").set(auth());
    expect(both.body.kpis.orders_count).toBeGreaterThanOrEqual(2);
  });

  it("filters sales, top items and payment breakdown by branch", async () => {
    const sales = await request(app)
      .get(`/api/reports/sales?group=day&branch_id=${branchA}`)
      .set(auth());
    expect(sales.status).toBe(200);
    const orders = sales.body.series.reduce((sum, row) => sum + Number(row.orders_count), 0);
    expect(orders).toBe(1);
    expect(Number(sales.body.series.reduce((sum, row) => sum + Number(row.revenue), 0))).toBeGreaterThan(0);

    const top = await request(app).get(`/api/reports/top-items?branch_id=${branchA}`).set(auth());
    expect(top.status).toBe(200);
    expect(top.body.items.length).toBeGreaterThanOrEqual(1);
    expect(top.body.items.reduce((sum, row) => sum + Number(row.qty_sold), 0)).toBe(1);

    const payments = await request(app)
      .get(`/api/reports/payment-breakdown?branch_id=${branchA}`)
      .set(auth());
    expect(payments.status).toBe(200);
    const cash = payments.body.breakdown.find((row) => row.method === "cash");
    expect(cash).toBeTruthy();
    expect(Number(cash.total)).toBeGreaterThan(0);

    const types = await request(app).get(`/api/reports/order-types?branch_id=${branchB}`).set(auth());
    expect(types.status).toBe(200);
    expect(types.body.types.reduce((sum, row) => sum + Number(row.count), 0)).toBe(1);
  });

  it("rejects a branch filter that is not part of the restaurant", async () => {
    const res = await request(app)
      .get("/api/reports/kpis?branch_id=00000000-0000-0000-0000-0000000000ff")
      .set(auth());
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });
});
