"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const { fanout } = require("../src/ws/fanout");

const pool = adminPool;
let token;
let restaurantId;
let tableId;
let tableNumber;

const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0503333333", password: "123456" });
  if (login.status !== 200) throw new Error(`login failed: ${login.status}`);
  token = login.body.access_token;
  restaurantId = login.body.user.restaurant_id;

  const next = await pool.query(
    "SELECT COALESCE(MAX(table_number), 0) + 1 AS n FROM tables WHERE restaurant_id = $1",
    [restaurantId]
  );
  tableNumber = next.rows[0].n;
  const table = await pool.query(
    "INSERT INTO tables (restaurant_id, table_number, capacity) VALUES ($1, $2, 4) RETURNING id",
    [restaurantId, tableNumber]
  );
  tableId = table.rows[0].id;
});

afterAll(async () => {
  if (tableId) {
    await pool.query("DELETE FROM service_requests WHERE table_id = $1", [tableId]);
    await pool.query("DELETE FROM tables WHERE id = $1", [tableId]);
  }
  await pool.end();
});

describe("service request real-time event (Phase 16)", () => {
  it("broadcasts on create and close, but not on a duplicate tap", async () => {
    const spy = jest.spyOn(fanout, "publish");
    try {
      const created = await request(app)
        .post("/api/service-requests")
        .set(auth())
        .send({ table_id: tableId, kind: "waiter" });
      expect(created.status).toBe(201);
      expect(spy).toHaveBeenCalledWith(
        `restaurant:${restaurantId}`,
        expect.objectContaining({ type: "service:request", restaurant_id: restaurantId })
      );

      spy.mockClear();
      const duplicate = await request(app)
        .post("/api/service-requests")
        .set(auth())
        .send({ table_id: tableId, kind: "waiter" });
      expect(duplicate.status).toBe(200);
      expect(duplicate.body.duplicate).toBe(true);
      expect(spy).not.toHaveBeenCalled();

      const closed = await request(app)
        .patch(`/api/service-requests/${created.body.request.id}`)
        .set(auth())
        .send({ status: "done" });
      expect(closed.status).toBe(200);
      expect(spy).toHaveBeenCalledWith(
        `restaurant:${restaurantId}`,
        expect.objectContaining({ type: "service:request", restaurant_id: restaurantId })
      );
    } finally {
      spy.mockRestore();
    }
  });
});
