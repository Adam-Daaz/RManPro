"use strict";

const request = require("supertest");
const app = require("../src/app");
const { pool } = require("../src/db/pool");

let token;
let restaurantId;
let staffId;
const inserted = [];

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app).post("/api/auth/login").send({ phone: "0501111111", password: "Admin@1234" });
  token = login.body.access_token;
  const r = await pool.query("SELECT id, restaurant_id FROM staff WHERE phone='0501111111'");
  staffId = r.rows[0].id;
  restaurantId = r.rows[0].restaurant_id;

  const a = await pool.query(
    `INSERT INTO audit_log (restaurant_id, actor_id, actor_role, action, entity_type, entity_id, details)
     VALUES ($1,$2,'admin','test.export','order',gen_random_uuid(),$3) RETURNING id`,
    [restaurantId, staffId, JSON.stringify({ note: "=SUM(A1)", value: 42 })]
  );
  inserted.push(a.rows[0].id);
  const b = await pool.query(
    `INSERT INTO audit_log (restaurant_id, actor_id, actor_role, action, entity_type, entity_id, details)
     VALUES ($1,$2,'admin','test.other','customer',gen_random_uuid(),$3) RETURNING id`,
    [restaurantId, staffId, JSON.stringify({ note: "safe" })]
  );
  inserted.push(b.rows[0].id);
  const c = await pool.query(
    `INSERT INTO audit_log (restaurant_id, actor_id, actor_role, action, entity_type, entity_id, details)
     VALUES ($1,$2,'admin','=evil','customer',gen_random_uuid(),$3) RETURNING id`,
    [restaurantId, staffId, JSON.stringify({ note: "safe" })]
  );
  inserted.push(c.rows[0].id);
});

afterAll(async () => {
  if (inserted.length) {
    await pool.query("DELETE FROM audit_log WHERE id = ANY($1)", [inserted]);
  }
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("audit export", () => {
  it("filters by action in JSON", async () => {
    const res = await request(app).get("/api/audit?action=test.export").set(auth());
    expect(res.status).toBe(200);
    expect(res.body.entries.every((e) => e.action === "test.export")).toBe(true);
    expect(res.body.entries.length).toBeGreaterThanOrEqual(1);
  });

  it("exports CSV with headers and neutralized formula", async () => {
    const res = await request(app).get("/api/audit?format=csv&limit=1000").set(auth());
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.headers["content-disposition"]).toMatch(/attachment/);
    expect(res.text).toContain("id,actor_id,actor_name");
    expect(res.text).toContain("details");
    expect(res.text).toContain("'=evil");
  });

  it("rejects invalid date filters", async () => {
    const res = await request(app).get("/api/audit?from=not-a-date").set(auth());
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("respects limit", async () => {
    const res = await request(app).get("/api/audit?limit=1").set(auth());
    expect(res.status).toBe(200);
    expect(res.body.entries.length).toBeLessThanOrEqual(1);
  });
});