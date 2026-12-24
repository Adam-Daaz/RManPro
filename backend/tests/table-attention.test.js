"use strict";

/**
 * prep time and the late table:
 *   * a line stores prep_seconds when it turns ready, and clears it when it
 *     goes back to the kitchen;
 *   * the server marks a table late when its oldest open bill passed the
 *     attention limit.
 *
 * The suite owns its restaurant, so no other test sees its tables or bills.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT = "a0000000-0000-0000-0000-0000000000d1";
const ADMIN_ID = "b0000000-0000-0000-0000-0000000000d1";
const ADMIN_PHONE = "0508888888";
const ADMIN_HASH = "$2b$10$z07s7V8PUuBwal5UzEU2BuFu/Ddsw1f6Q0JGth1bknch7NpNnxSpy";
const LIMIT_MINUTES = 15;

let adminToken;
let lateTableId;
let freshTableId;
let lateOrderId;
let freshOrderId;
let lineId;

const auth = () => ({ Authorization: `Bearer ${adminToken}` });

beforeAll(async () => {
  await pool.query("SELECT 1");

  // Bills block a plain delete, so clear the logs and the bills of the last run.
  await pool.query("DELETE FROM order_item_status_log WHERE restaurant_id = $1", [RESTAURANT]);
  await pool.query("DELETE FROM order_status_log WHERE restaurant_id = $1", [RESTAURANT]);
  await pool.query("DELETE FROM orders WHERE restaurant_id = $1", [RESTAURANT]);
  await pool.query("DELETE FROM tables WHERE restaurant_id = $1", [RESTAURANT]);

  await pool.query(
    `INSERT INTO restaurants (id, name, legal_name, vat_number, cr_number, phone, address,
                              timezone, tax_mode, tax_rate, service_charge_rate, is_active)
     VALUES ($1, 'مطعم التأخير', 'مطعم التأخير', '3000000000000d1', '1010000003',
             '0110000003', 'الرياض', 'Asia/Riyadh', 'inclusive', 0.15, 0, TRUE)
     ON CONFLICT (id) DO NOTHING`,
    [RESTAURANT]
  );
  await pool.query(
    `INSERT INTO staff (id, restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at)
     VALUES ($1, $2, 'مدير التأخير', $3, 'admin', $4, 9000, '2025-01-01')
     ON CONFLICT (id) DO NOTHING`,
    [ADMIN_ID, RESTAURANT, ADMIN_PHONE, ADMIN_HASH]
  );
  // The restaurant alert limit is the fallback when the branch sets none.
  await pool.query(
    `UPDATE restaurants
        SET settings = COALESCE(settings, '{}'::jsonb)
                       || jsonb_build_object('alerts', jsonb_build_object('overdue_minutes', $2::int))
      WHERE id = $1`,
    [RESTAURANT, LIMIT_MINUTES]
  );

  const tables = await pool.query(
    `INSERT INTO tables (restaurant_id, table_number, capacity, area, status)
     VALUES ($1, 101, 4, 'A', 'occupied'), ($1, 102, 2, 'A', 'free')
     RETURNING id, table_number`,
    [RESTAURANT]
  );
  lateTableId = tables.rows.find((t) => t.table_number === 101).id;
  freshTableId = tables.rows.find((t) => t.table_number === 102).id;

  const late = await pool.query(
    `INSERT INTO orders (restaurant_id, order_type, status, payment_status, table_id, created_at)
     VALUES ($1, 'dine_in', 'confirmed', 'unpaid', $2, now() - interval '45 minutes')
     RETURNING id`,
    [RESTAURANT, lateTableId]
  );
  lateOrderId = late.rows[0].id;

  const fresh = await pool.query(
    `INSERT INTO orders (restaurant_id, order_type, status, payment_status, table_id, created_at)
     VALUES ($1, 'dine_in', 'confirmed', 'unpaid', $2, now() - interval '5 minutes')
     RETURNING id`,
    [RESTAURANT, freshTableId]
  );
  freshOrderId = fresh.rows[0].id;

  const line = await pool.query(
    `INSERT INTO order_items (restaurant_id, order_id, name_snapshot, unit_price, qty, status)
     VALUES ($1, $2, 'شاي', 5, 1, 'pending')
     RETURNING id`,
    [RESTAURANT, freshOrderId]
  );
  lineId = line.rows[0].id;

  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: ADMIN_PHONE, password: "Admin@1234" });
  if (login.status !== 200) throw new Error(`login failed: ${login.status}`);
  adminToken = login.body.access_token;
});

afterAll(async () => {
  await pool.end();
});

async function setLineStatus(status) {
  return request(app)
    .patch(`/api/orders/${freshOrderId}/items/${lineId}/status`)
    .set(auth())
    .send({ status, source: "kds" });
}

describe("late table, decided by the server", () => {
  it("marks only the table whose bill passed the limit", async () => {
    const res = await request(app).get("/api/tables").set(auth());
    expect(res.status).toBe(200);

    const late = res.body.tables.find((t) => t.id === lateTableId);
    const fresh = res.body.tables.find((t) => t.id === freshTableId);

    expect(late.is_late).toBe(true);
    expect(late.open_minutes).toBeGreaterThanOrEqual(45);
    expect(late.attention_minutes).toBe(LIMIT_MINUTES);
    expect(late.open_order_id).toBe(lateOrderId);

    expect(fresh.is_late).toBe(false);
    expect(fresh.open_minutes).toBeLessThan(LIMIT_MINUTES);
  });
});

describe("branch late-table limit", () => {
  const BRANCH = "c0000000-0000-0000-0000-0000000000d2";

  afterAll(async () => {
    await pool.query("DELETE FROM branches WHERE id = $1", [BRANCH]);
  });

  it("uses the default branch limit before the restaurant limit", async () => {
    await pool.query(
      `INSERT INTO branches (id, restaurant_id, name, is_default, settings)
       VALUES ($1, $2, 'فرع التأخير', TRUE, '{}'::jsonb)
       ON CONFLICT (id) DO UPDATE SET settings = '{}'::jsonb, is_default = TRUE`,
      [BRANCH, RESTAURANT]
    );

    const saved = await request(app)
      .patch(`/api/branches/${BRANCH}/settings`)
      .set(auth())
      .send({ settings: { table_attention_minutes: 60 } });
    expect(saved.status).toBe(200);
    expect(saved.body.settings.table_attention_minutes).toBe(60);

    const relaxed = await request(app).get("/api/tables").set(auth());
    const late = relaxed.body.tables.find((t) => t.id === lateTableId);
    expect(late.attention_minutes).toBe(60);
    expect(late.is_late).toBe(false);

    await request(app)
      .patch(`/api/branches/${BRANCH}/settings`)
      .set(auth())
      .send({ settings: { table_attention_minutes: 10 } });
    const strict = await request(app).get("/api/tables").set(auth());
    const again = strict.body.tables.find((t) => t.id === lateTableId);
    expect(again.attention_minutes).toBe(10);
    expect(again.is_late).toBe(true);
  });

  it("rejects a limit outside 5..180 minutes", async () => {
    for (const minutes of [4, 0, 181, 12.5, "later"]) {
      const res = await request(app)
        .patch(`/api/branches/${BRANCH}/settings`)
        .set(auth())
        .send({ settings: { table_attention_minutes: minutes } });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("validation_error");
    }
  });
});

describe("prep time per line", () => {
  it("stores prep_seconds when the line turns ready, and clears it on recall", async () => {
    const preparing = await setLineStatus("preparing");
    expect(preparing.status).toBe(200);
    expect(preparing.body.item.prep_seconds).toBeNull();

    const ready = await setLineStatus("ready");
    expect(ready.status).toBe(200);
    expect(ready.body.item.ready_at).toBeTruthy();
    expect(Number.isInteger(ready.body.item.prep_seconds)).toBe(true);
    expect(ready.body.item.prep_seconds).toBeGreaterThanOrEqual(0);

    const stored = await pool.query("SELECT prep_seconds FROM order_items WHERE id = $1", [lineId]);
    expect(stored.rows[0].prep_seconds).toBe(ready.body.item.prep_seconds);

    const recalled = await setLineStatus("preparing");
    expect(recalled.status).toBe(200);
    expect(recalled.body.item.prep_seconds).toBeNull();
  });
});
