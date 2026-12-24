"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";

let tableId;
let menuItemId;
let unavailableItemId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const t = await pool.query("SELECT id FROM tables WHERE id = 'e0000000-0000-0000-0000-000000000001'");
  tableId = t.rows[0].id;
  const m = await pool.query(
    "SELECT id FROM menu_items WHERE restaurant_id = $1 AND is_available = TRUE AND is_active = TRUE LIMIT 1",
    [RESTAURANT]
  );
  menuItemId = m.rows[0].id;

  // Own item for the sold-out test: turning the shared item off would break
  // every other test file that creates an order at the same time.
  const cat = await pool.query("SELECT id FROM categories WHERE restaurant_id = $1 ORDER BY id LIMIT 1", [RESTAURANT]);
  const created = await pool.query(
    `INSERT INTO menu_items (restaurant_id, category_id, name, price, is_available)
     VALUES ($1, $2, $3, 10, FALSE) RETURNING id`,
    [RESTAURANT, cat.rows[0].id, `صنف نفد للطلب العام ${Date.now()}`]
  );
  unavailableItemId = created.rows[0].id;
});

afterAll(async () => {
  await pool.query("DELETE FROM menu_items WHERE id = $1", [unavailableItemId]);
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
    const res = await request(app)
      .post("/api/orders/public")
      .send({
        restaurant_id: RESTAURANT,
        items: [{ menu_item_id: unavailableItemId, quantity: 1, unit_price: 10 }],
      });
    expect(res.status).toBe(409);
  });
});
