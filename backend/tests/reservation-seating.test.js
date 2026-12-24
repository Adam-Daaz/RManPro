"use strict";

/**
 * Atlas phase 6 — reservation to order.
 *
 * One tap seats the party: an empty dine-in order opens on the booked table,
 * the table turns busy and the booking stores the order. A second tap returns
 * the same order. A booking that passed its grace time without a seat becomes
 * a no-show on the sweep.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const { markNoShows } = require("../src/controllers/reservations");

let adminToken;
let cashierToken;
let restaurantId;
let branchId;
let tableId;
const reservationIds = [];
const orderIds = [];

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

async function booking({ minutesAhead = 60, table = true } = {}) {
  const res = await request(app)
    .post("/api/reservations")
    .set(auth(cashierToken))
    .send({
      guest_name: "ضيف الجلوس",
      party_size: 2,
      reserved_at: new Date(Date.now() + minutesAhead * 60000).toISOString(),
      table_id: table ? tableId : null,
      branch_id: branchId,
    });
  expect(res.status).toBe(201);
  reservationIds.push(res.body.reservation.id);
  return res.body.reservation;
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  adminToken = await login("0501111111", "Admin@1234");
  cashierToken = await login("0503333333", "123456");

  const staff = await pool.query("SELECT restaurant_id FROM staff WHERE phone = $1", [
    "0502222222",
  ]);
  restaurantId = staff.rows[0].restaurant_id;

  const branch = await request(app)
    .post("/api/branches")
    .set(auth(adminToken))
    .send({ name: `جلوس ${String(Date.now()).slice(-6)}` });
  expect(branch.status).toBe(201);
  branchId = branch.body.branch.id;

  const next = await pool.query(
    "SELECT COALESCE(MAX(table_number), 0) + 1 AS number FROM tables WHERE restaurant_id = $1",
    [restaurantId]
  );
  const table = await pool.query(
    `INSERT INTO tables (restaurant_id, table_number, capacity)
     VALUES ($1, $2, 4) RETURNING id`,
    [restaurantId, next.rows[0].number]
  );
  tableId = table.rows[0].id;
});

afterAll(async () => {
  if (orderIds.length) {
    await pool.query("DELETE FROM orders WHERE id = ANY($1::uuid[])", [orderIds]);
  }
  if (reservationIds.length) {
    await pool.query("DELETE FROM table_reservations WHERE id = ANY($1::uuid[])", [
      reservationIds,
    ]);
  }
  if (tableId) await pool.query("DELETE FROM tables WHERE id = $1", [tableId]);
  if (branchId) await pool.query("DELETE FROM branches WHERE id = $1", [branchId]);
  await pool.end();
});

describe("reservation to order", () => {
  it("seats the party on its table and opens one order", async () => {
    const booked = await booking();

    const seated = await request(app)
      .post(`/api/reservations/${booked.id}/seat`)
      .set(auth(cashierToken));
    expect(seated.status).toBe(201);
    expect(seated.body.order_id).toBeTruthy();
    expect(seated.body.reservation.seated_at).toBeTruthy();
    orderIds.push(seated.body.order_id);

    const table = await pool.query("SELECT status FROM tables WHERE id = $1", [tableId]);
    expect(table.rows[0].status).toBe("occupied");

    const order = await pool.query(
      "SELECT order_type, status, table_id, branch_id FROM orders WHERE id = $1",
      [seated.body.order_id]
    );
    expect(order.rows[0].order_type).toBe("dine_in");
    expect(order.rows[0].status).toBe("pending");
    expect(order.rows[0].table_id).toBe(tableId);
    expect(order.rows[0].branch_id).toBe(branchId);

    // A second tap is a double click, not a second bill.
    const again = await request(app)
      .post(`/api/reservations/${booked.id}/seat`)
      .set(auth(cashierToken));
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBe(true);
    expect(again.body.order_id).toBe(seated.body.order_id);
  });

  it("refuses a booking with no table", async () => {
    const booked = await booking({ table: false });
    const res = await request(app)
      .post(`/api/reservations/${booked.id}/seat`)
      .set(auth(cashierToken));
    expect(res.status).toBe(400);
  });

  it("marks an unseated booking past the grace time as a no-show", async () => {
    const old = await pool.query(
      `INSERT INTO table_reservations
         (restaurant_id, branch_id, table_id, guest_name, party_size, reserved_at, status)
       VALUES ($1, $2, $3, 'ضيف متأخر', 2, now() - interval '2 hours', 'confirmed')
       RETURNING id`,
      [restaurantId, branchId, tableId]
    );
    reservationIds.push(old.rows[0].id);

    const fresh = await booking();

    await markNoShows();

    const rows = await pool.query(
      "SELECT id, status FROM table_reservations WHERE id = ANY($1::uuid[])",
      [[old.rows[0].id, fresh.id]]
    );
    const byId = new Map(rows.rows.map((r) => [r.id, r.status]));
    expect(byId.get(old.rows[0].id)).toBe("no_show");
    // A booking that is still in the future keeps its state.
    expect(byId.get(fresh.id)).toBe("requested");
  });
});
