"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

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

describe("audit filters", () => {
  const ids = [];

  beforeAll(async () => {
    const rows = [
      // 20:30 UTC on Jan 15 is 23:30 in Riyadh: still Jan 15 locally.
      // 21:30 UTC on Jan 15 is 00:30 on Jan 16 in Riyadh: belongs to Jan 16.
      ["test.filter.night", "manager", "2026-01-15T20:30:00Z", { note: "search-needle" }],
      ["test.filter.nextday", "manager", "2026-01-15T21:30:00Z", { note: "other" }],
      ["test.filter.cashier", "cashier", "2026-01-15T10:00:00Z", { note: "needle-second" }],
    ];
    for (const [action, role, createdAt, details] of rows) {
      const r = await pool.query(
        `INSERT INTO audit_log (restaurant_id, actor_id, actor_role, action, entity_type, entity_id, details, created_at)
         VALUES ($1,$2,$3,$4,'order',gen_random_uuid(),$5,$6::timestamptz) RETURNING id`,
        [restaurantId, staffId, role, action, JSON.stringify(details), createdAt]
      );
      ids.push(r.rows[0].id);
    }
  });

  afterAll(async () => {
    if (ids.length) await pool.query("DELETE FROM audit_log WHERE id = ANY($1)", [ids]);
  });

  it("treats a date-only range as full local days in Riyadh", async () => {
    const res = await request(app)
      .get("/api/audit?from=2026-01-15&to=2026-01-15&action=test.filter.night")
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.entries.map((e) => e.action)).toEqual(["test.filter.night"]);

    // The 00:30 Riyadh event is on Jan 16 locally, so it is excluded on Jan 15.
    const next = await request(app)
      .get("/api/audit?from=2026-01-15&to=2026-01-15&action=test.filter.nextday")
      .set(auth());
    expect(next.status).toBe(200);
    expect(next.body.entries).toHaveLength(0);

    const included = await request(app)
      .get("/api/audit?from=2026-01-16&to=2026-01-16&action=test.filter.nextday")
      .set(auth());
    expect(included.body.entries).toHaveLength(1);
  });

  it("searches action, entity and details text", async () => {
    const res = await request(app).get("/api/audit?search=search-needle").set(auth());
    expect(res.status).toBe(200);
    expect(res.body.entries.some((e) => e.action === "test.filter.night")).toBe(true);
  });

  it("filters by actor role", async () => {
    const res = await request(app)
      .get("/api/audit?actor_role=cashier&from=2026-01-15&to=2026-01-15&search=test.filter")
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.entries.every((e) => e.actor_role === "cashier")).toBe(true);
    expect(res.body.entries.some((e) => e.action === "test.filter.nextday")).toBe(false);
  });
});