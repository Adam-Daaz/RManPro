"use strict";

/**
 * Phase 6 of the URY plan — table reservations and service requests.
 *
 * Pins the two rules the screen depends on: a booking moves through its
 * states and stays on its day, and a table can have only one open request of
 * each kind (the partial unique index), so a second tap returns the open row.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let adminToken;
let managerToken;
let cashierToken;
let restaurantId;
let branchId;
let tableId;
let reservationId;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

// A fixed noon slot in Riyadh, N days from today. Keeps the booking and the
// list query on the same Riyadh day no matter what the UTC clock says.
function riyadhDayPlus(days) {
  const base = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(base);
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  adminToken = await login("0501111111", "Admin@1234");
  managerToken = await login("0502222222", "Admin@1234");
  cashierToken = await login("0503333333", "123456");

  const staff = await pool.query("SELECT restaurant_id FROM staff WHERE phone = $1", ["0502222222"]);
  restaurantId = staff.rows[0].restaurant_id;

  const branch = await request(app)
    .post("/api/branches")
    .set(auth(adminToken))
    .send({ name: `حجوزات ${String(Date.now()).slice(-6)}` });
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
  await pool.query("DELETE FROM service_requests WHERE table_id = $1", [tableId]);
  await pool.query("DELETE FROM table_reservations WHERE table_id = $1", [tableId]);
  if (tableId) await pool.query("DELETE FROM tables WHERE id = $1", [tableId]);
  if (branchId) await pool.query("DELETE FROM branches WHERE id = $1", [branchId]);
  await pool.end();
});

describe("table reservations", () => {
  it("records a booking, lists it for its day, then moves its state", async () => {
    const created = await request(app)
      .post("/api/reservations")
      .set(auth(cashierToken))
      .send({
        guest_name: "ضيف اختبار",
        guest_phone: "0500000000",
        party_size: 4,
        reserved_at: `${riyadhDayPlus(1)}T12:00:00+03:00`,
        table_id: tableId,
        branch_id: branchId,
        note: "قرب النافذة",
      });
    expect(created.status).toBe(201);
    expect(created.body.reservation.status).toBe("requested");
    reservationId = created.body.reservation.id;

    const list = await request(app)
      .get(`/api/reservations?date=${riyadhDayPlus(1)}`)
      .set(auth(cashierToken));
    expect(list.status).toBe(200);
    const found = list.body.reservations.find((row) => row.id === reservationId);
    expect(found).toBeTruthy();
    expect(found.guest_name).toBe("ضيف اختبار");
    expect(found.table_number).toBeTruthy();
    expect(list.body.open_count).toBeGreaterThanOrEqual(1);

    const confirmed = await request(app)
      .patch(`/api/reservations/${reservationId}`)
      .set(auth(managerToken))
      .send({ status: "confirmed" });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.reservation.status).toBe("confirmed");

    const noShow = await request(app)
      .patch(`/api/reservations/${reservationId}`)
      .set(auth(cashierToken))
      .send({ status: "no_show" });
    expect(noShow.status).toBe(200);
    expect(noShow.body.reservation.status).toBe("no_show");
  });

  it("rejects a bad party size, a bad time and a table from another restaurant", async () => {
    const body = {
      guest_name: "ضيف",
      party_size: 2,
      reserved_at: new Date().toISOString(),
    };

    const zero = await request(app)
      .post("/api/reservations")
      .set(auth(cashierToken))
      .send({ ...body, party_size: 0 });
    expect(zero.status).toBe(400);

    const noName = await request(app)
      .post("/api/reservations")
      .set(auth(cashierToken))
      .send({ ...body, guest_name: "   " });
    expect(noName.status).toBe(400);

    const badTime = await request(app)
      .post("/api/reservations")
      .set(auth(cashierToken))
      .send({ ...body, reserved_at: "not a time" });
    expect(badTime.status).toBe(400);

    const badTable = await request(app)
      .post("/api/reservations")
      .set(auth(cashierToken))
      .send({ ...body, table_id: "00000000-0000-0000-0000-000000000000" });
    expect(badTable.status).toBe(400);

    const badStatus = await request(app)
      .patch(`/api/reservations/${reservationId}`)
      .set(auth(cashierToken))
      .send({ status: "seated" });
    expect(badStatus.status).toBe(400);
  });

  it("deletes a booking", async () => {
    const removed = await request(app)
      .delete(`/api/reservations/${reservationId}`)
      .set(auth(managerToken));
    expect(removed.status).toBe(200);

    const again = await request(app)
      .delete(`/api/reservations/${reservationId}`)
      .set(auth(managerToken));
    expect(again.status).toBe(404);
  });
});

describe("service requests", () => {
  it("keeps one open request per table and kind, then closes it", async () => {
    const created = await request(app)
      .post("/api/service-requests")
      .set(auth(cashierToken))
      .send({ table_id: tableId, kind: "waiter", branch_id: branchId });
    expect(created.status).toBe(201);
    expect(created.body.duplicate).toBe(false);
    const requestId = created.body.request.id;

    // The same button again does not add a second row.
    const repeated = await request(app)
      .post("/api/service-requests")
      .set(auth(cashierToken))
      .send({ table_id: tableId, kind: "waiter" });
    expect(repeated.status).toBe(200);
    expect(repeated.body.duplicate).toBe(true);
    expect(repeated.body.request.id).toBe(requestId);

    // Another kind is its own request.
    const water = await request(app)
      .post("/api/service-requests")
      .set(auth(cashierToken))
      .send({ table_id: tableId, kind: "water" });
    expect(water.status).toBe(201);

    const list = await request(app).get("/api/service-requests").set(auth(cashierToken));
    expect(list.status).toBe(200);
    expect(list.body.requests).toHaveLength(2);
    expect(list.body.requests[0].table_number).toBeTruthy();

    const closed = await request(app)
      .patch(`/api/service-requests/${requestId}`)
      .set(auth(cashierToken))
      .send({ status: "done" });
    expect(closed.status).toBe(200);
    expect(closed.body.request.status).toBe("done");

    // Closing it frees the slot, so the same request can be opened again.
    const reopened = await request(app)
      .post("/api/service-requests")
      .set(auth(cashierToken))
      .send({ table_id: tableId, kind: "waiter" });
    expect(reopened.status).toBe(201);
    expect(reopened.body.request.id).not.toBe(requestId);

    const stillOpen = await request(app).get("/api/service-requests").set(auth(cashierToken));
    expect(stillOpen.body.requests).toHaveLength(2);
  });

  it("rejects an unknown kind and a missing table", async () => {
    const badKind = await request(app)
      .post("/api/service-requests")
      .set(auth(cashierToken))
      .send({ table_id: tableId, kind: "coffee" });
    expect(badKind.status).toBe(400);

    const noTable = await request(app)
      .post("/api/service-requests")
      .set(auth(cashierToken))
      .send({ kind: "waiter" });
    expect(noTable.status).toBe(400);

    const badClose = await request(app)
      .patch("/api/service-requests/00000000-0000-0000-0000-000000000000")
      .set(auth(cashierToken))
      .send({ status: "done" });
    expect(badClose.status).toBe(404);
  });
});
