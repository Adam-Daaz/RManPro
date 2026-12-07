"use strict";

const request = require("supertest");
const app = require("../src/app");
const { pool } = require("../src/db/pool");

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";

let tableId;
let menuItemId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const t = await pool.query("SELECT id FROM tables ORDER BY id LIMIT 1");
  tableId = t.rows[0].id;
  const m = await pool.query(
    "SELECT id FROM menu_items WHERE restaurant_id = $1 AND is_available = TRUE AND is_active = TRUE LIMIT 1",
    [RESTAURANT]
  );
  menuItemId = m.rows[0].id;
});

afterAll(async () => {
  await pool.end();
});

describe("public self-ordering", () => {
  it("serves the public menu by restaurant", async () => {
    const res = await request(app).get(`/api/menu/public?restaurant_id=${RESTAURANT}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.categories)).toBe(true);
    expect(res.body.restaurant_id).toBe(RESTAURANT);
  });

  it("serves the public menu by table", async () => {
    const res = await request(app).get(`/api/menu/public?table_id=${tableId}`);
    expect(res.status).toBe(200);
    expect(res.body.table_id).toBe(tableId);
  });

  it("rejects missing restaurant/table", async () => {
    const res = await request(app).get("/api/menu/public");
    expect(res.status).toBe(400);
  });

  it("creates a takeaway order without auth", async () => {
    const res = await request(app)
      .post("/api/orders/public")
      .send({
        restaurant_id: RESTAURANT,
        items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }],
        customer_name: "Guest",
      });
    expect(res.status).toBe(201);
    expect(res.body.order.status).toBe("pending");
    expect(res.body.order.order_type).toBe("takeaway");
  });

  it("creates a dine-in order and marks the table occupied", async () => {
    // free the table first
    await pool.query("UPDATE tables SET status = 'free' WHERE id = $1", [tableId]);
    const res = await request(app)
      .post("/api/orders/public")
      .send({
        table_id: tableId,
        items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }],
      });
    expect(res.status).toBe(201);
    expect(res.body.order.order_type).toBe("dine_in");
    const t = await pool.query("SELECT status FROM tables WHERE id = $1", [tableId]);
    expect(t.rows[0].status).toBe("occupied");
  });

  it("rejects an unavailable menu item", async () => {
    await pool.query("UPDATE menu_items SET is_available = FALSE WHERE id = $1", [menuItemId]);
    const res = await request(app)
      .post("/api/orders/public")
      .send({
        restaurant_id: RESTAURANT,
        items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }],
      });
    expect(res.status).toBe(409);
    await pool.query("UPDATE menu_items SET is_available = TRUE WHERE id = $1", [menuItemId]);
  });
});
