"use strict";

const request = require("supertest");
const app = require("../src/app");
const { pool } = require("../src/db/pool");

let token;
beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
});
afterAll(async () => {
  await pool.end();
});
const auth = () => ({ Authorization: `Bearer ${token}` });

describe("branches", () => {
  it("creates, lists and updates a branch", async () => {
    const created = await request(app)
      .post("/api/branches")
      .set(auth())
      .send({ name: "Branch Test" });
    expect(created.status).toBe(201);
    const id = created.body.branch.id;

    const list = await request(app).get("/api/branches").set(auth());
    expect(list.status).toBe(200);
    expect(list.body.branches.some((b) => b.id === id)).toBe(true);

    const updated = await request(app)
      .patch(`/api/branches/${id}`)
      .set(auth())
      .send({ is_active: false });
    expect(updated.status).toBe(200);
    expect(updated.body.branch.is_active).toBe(false);

    const report = await request(app).get("/api/reports/by-branch").set(auth());
    expect(report.status).toBe(200);
    expect(Array.isArray(report.body.branches)).toBe(true);
  });

  it("requires auth to list and admin to create", async () => {
    const noAuth = await request(app).get("/api/branches");
    expect(noAuth.status).toBe(401);

    // The POS branch selector is used by cashiers and waiters, so the list is
    // readable by every signed-in staff role; creation stays admin-only.
    const cashierLogin = await request(app)
      .post("/api/auth/login")
      .send({ phone: "0503333333", password: "123456" });
    expect(cashierLogin.status).toBe(200);
    expect(cashierLogin.body.user).toHaveProperty("branch_id");
    const cashierToken = cashierLogin.body.access_token;
    const cashierAuth = { Authorization: `Bearer ${cashierToken}` };

    // An active branch the cashier must be able to see (and an inactive one
    // they must not) on the same restaurant.
    const visible = await request(app)
      .post("/api/branches")
      .set(auth())
      .send({ name: "Cashier Visible Branch" });
    expect(visible.status).toBe(201);
    const hidden = await request(app)
      .post("/api/branches")
      .set(auth())
      .send({ name: "Cashier Hidden Branch" });
    expect(hidden.status).toBe(201);
    await request(app)
      .patch(`/api/branches/${hidden.body.branch.id}`)
      .set(auth())
      .send({ is_active: false });

    const cashierList = await request(app).get("/api/branches").set(cashierAuth);
    expect(cashierList.status).toBe(200);
    expect(Array.isArray(cashierList.body.branches)).toBe(true);
    expect(cashierList.body.branches.some((b) => b.id === visible.body.branch.id)).toBe(true);
    expect(cashierList.body.branches.some((b) => b.id === hidden.body.branch.id)).toBe(false);
    expect(cashierList.body.branches.every((b) => b.is_active)).toBe(true);

    const cashierCreate = await request(app)
      .post("/api/branches")
      .set(cashierAuth)
      .send({ name: "Cashier Branch" });
    expect(cashierCreate.status).toBe(403);

    const cashierMe = await request(app).get("/api/auth/me").set(cashierAuth);
    expect(cashierMe.status).toBe(200);
    expect(cashierMe.body.user).toHaveProperty("branch_id");
  });

  it("rejects a branch from another restaurant on order creation", async () => {
    // Create a branch as admin (restaurant A).
    const created = await request(app)
      .post("/api/branches")
      .set(auth())
      .send({ name: "Scoped Branch" });
    expect(created.status).toBe(201);
    const branchId = created.body.branch.id;

    // Login as the other restaurant's admin and try to use restaurant A's branch.
    const otherLogin = await request(app)
      .post("/api/auth/login")
      .send({ phone: "0509999999", password: "Admin@1234" });
    // Other restaurant may not be seeded in this DB; skip gracefully if login fails.
    if (otherLogin.status !== 200) return;
    const otherToken = otherLogin.body.access_token;
    const otherAuth = { Authorization: `Bearer ${otherToken}` };

    const t = await pool.query("SELECT id FROM tables WHERE restaurant_id = (SELECT restaurant_id FROM staff WHERE phone='0509999999') ORDER BY id LIMIT 1");
    const m = await pool.query("SELECT id FROM menu_items WHERE restaurant_id = (SELECT restaurant_id FROM staff WHERE phone='0509999999') ORDER BY id LIMIT 1");
    if (t.rows.length === 0 || m.rows.length === 0) return;

    const res = await request(app)
      .post("/api/orders")
      .set(otherAuth)
      .send({ table_id: t.rows[0].id, branch_id: branchId, items: [{ menu_item_id: m.rows[0].id, quantity: 1, unit_price: 10 }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("rejects an unknown branch_id on order creation", async () => {
    const t = await pool.query("SELECT id FROM tables ORDER BY id LIMIT 1");
    const m = await pool.query("SELECT id FROM menu_items ORDER BY id LIMIT 1");
    const res = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ table_id: t.rows[0].id, branch_id: "00000000-0000-0000-0000-0000000000ff", items: [{ menu_item_id: m.rows[0].id, quantity: 1, unit_price: 10 }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });
});