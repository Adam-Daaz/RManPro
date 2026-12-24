"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
const createdIds = [];

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
});

afterAll(async () => {
  for (const id of createdIds) {
    await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [id]);
    await pool.query("DELETE FROM inventory_items WHERE id = $1", [id]);
  }
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("create inventory item", () => {
  it("creates an item and normalizes the unit", async () => {
    const res = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "Norm Item " + Date.now(), unit: "  pcs  ", quantity: 3 });
    expect(res.status).toBe(201);
    expect(res.body.item.unit).toBe("pcs");
    createdIds.push(res.body.item.id);
  });

  it("defaults unit to pcs when omitted", async () => {
    const res = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "Default Unit " + Date.now() });
    expect(res.status).toBe(201);
    expect(res.body.item.unit).toBe("pcs");
    createdIds.push(res.body.item.id);
  });

  it("rejects an invalid unit", async () => {
    const res = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "Bad Unit " + Date.now(), unit: "kilo" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("rejects a negative quantity", async () => {
    const res = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "Neg Qty " + Date.now(), quantity: -1 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("rejects a negative min_quantity", async () => {
    const res = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "Neg Min " + Date.now(), min_quantity: -2 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("rejects a negative unit_cost", async () => {
    const res = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "Neg Cost " + Date.now(), unit_cost: -3 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("rejects a negative reorder_point", async () => {
    const res = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "Neg RP " + Date.now(), reorder_point: -4 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("rejects a negative reorder_qty", async () => {
    const res = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "Neg RQ " + Date.now(), reorder_qty: -5 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("requires name", async () => {
    const res = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ unit: "pcs" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });
});
