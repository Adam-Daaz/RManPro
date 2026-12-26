"use strict";

const crypto = require("node:crypto");
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;
const {
  purgeArchivedTenants,
  PURGE_DISABLED_MESSAGE,
} = require("../scripts/purge-archived-tenants");

const SECRET = "test-provision-secret";
const PHONE = "0500000094";
const PASSWORD = "Password@1234";

function hashKey(key) {
  return crypto.createHash("sha256").update(String(key)).digest("hex");
}

async function archive(restaurantId) {
  return request(app)
    .post(`/api/tenants/${restaurantId}/archive`)
    .set("x-tenant-provision-secret", SECRET);
}

async function restore(restaurantId) {
  return request(app)
    .post(`/api/tenants/${restaurantId}/restore`)
    .set("x-tenant-provision-secret", SECRET);
}

async function login(restaurantId) {
  return request(app)
    .post("/api/auth/login")
    .send({ restaurant_id: restaurantId, phone: PHONE, password: PASSWORD });
}

beforeAll(() => {
  process.env.TENANT_PROVISION_SECRET = SECRET;
});

afterAll(async () => {
  await pool.end();
});

describe("tenant archive lifecycle", () => {
  let restaurantId;
  let tableId;
  let menuItemId;
  let categoryId;
  let channelId;
  let accessToken;
  let refreshToken;
  let orderId;
  const channelKey = "rman_archive_test_key";

  beforeAll(async () => {
    const res = await request(app)
      .post("/api/tenants")
      .set("x-tenant-provision-secret", SECRET)
      .send({ name: "Archive Cafe", adminName: "Archive Admin", adminPhone: PHONE, adminPassword: PASSWORD });
    restaurantId = res.body.restaurant_id;

    const cat = await pool.query(
      "INSERT INTO categories (restaurant_id, name, station) VALUES ($1, 'Drinks', 'kitchen') RETURNING id",
      [restaurantId]
    );
    categoryId = cat.rows[0].id;
    const item = await pool.query(
      "INSERT INTO menu_items (restaurant_id, category_id, name, price) VALUES ($1, $2, 'Tea', 10) RETURNING id",
      [restaurantId, categoryId]
    );
    menuItemId = item.rows[0].id;
    const table = await pool.query(
      "INSERT INTO tables (restaurant_id, table_number, capacity, status) VALUES ($1, 1, 2, 'free') RETURNING id",
      [restaurantId]
    );
    tableId = table.rows[0].id;

    const channel = await pool.query(
      `INSERT INTO aggregator_channels (restaurant_id, provider, api_key_hash)
       VALUES ($1, 'hungerstation', $2) RETURNING id`,
      [restaurantId, hashKey(channelKey)]
    );
    channelId = channel.rows[0].id;

    const session = await login(restaurantId);
    expect(session.status).toBe(200);
    accessToken = session.body.access_token;
    refreshToken = session.body.refresh_token;

    const order = await request(app)
      .post("/api/orders/public")
      .send({ restaurant_id: restaurantId, items: [{ menu_item_id: menuItemId, quantity: 1 }] });
    expect(order.status).toBe(201);
    orderId = order.body.order.id;
  });

  afterAll(async () => {
    await pool.query("DELETE FROM aggregator_channels WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM order_items WHERE order_id = $1", [orderId]).catch(() => {});
    await pool.query("DELETE FROM orders WHERE id = $1", [orderId]).catch(() => {});
    await pool.query("DELETE FROM refresh_tokens WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM menu_items WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM categories WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM tables WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]).catch(() => {});
  });

  it("archives a tenant and blocks login", async () => {
    const res = await archive(restaurantId);
    expect(res.status).toBe(200);

    const res2 = await login(restaurantId);
    expect(res2.status).toBe(403);
    expect(res2.body.error.code).toBe("tenant_archived");
  });

  it("blocks an active access token and refresh token while archived", async () => {
    const me = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${accessToken}`);
    expect(me.status).toBe(403);
    expect(me.body.error.code).toBe("tenant_archived");

    const refreshed = await request(app)
      .post("/api/auth/refresh")
      .send({ refresh_token: refreshToken });
    expect(refreshed.status).toBe(403);
    expect(refreshed.body.error.code).toBe("tenant_archived");
  });

  it("blocks public menu, public ordering, order status and aggregator intake", async () => {
    const menuByRestaurant = await request(app).get(`/api/menu/public?restaurant_id=${restaurantId}`);
    expect(menuByRestaurant.status).toBe(403);
    expect(menuByRestaurant.body.error.code).toBe("tenant_archived");

    const menuByTable = await request(app).get(`/api/menu/public?table_id=${tableId}`);
    expect(menuByTable.status).toBe(403);
    expect(menuByTable.body.error.code).toBe("tenant_archived");

    const create = await request(app)
      .post("/api/orders/public")
      .send({ restaurant_id: restaurantId, items: [{ menu_item_id: menuItemId, quantity: 1 }] });
    expect(create.status).toBe(403);
    expect(create.body.error.code).toBe("tenant_archived");

    const status = await request(app).get(`/api/orders/public/${orderId}`);
    expect(status.status).toBe(403);
    expect(status.body.error.code).toBe("tenant_archived");

    const intake = await request(app)
      .post("/api/aggregators/hungerstation/orders")
      .set("x-api-key", channelKey)
      .send({ external_order_id: "HS-ARCHIVED-1", items: [{ external_item_id: "x", quantity: 1 }] });
    expect(intake.status).toBe(403);
    expect(intake.body.error.code).toBe("tenant_archived");
  });

  it("restores a tenant and allows login and the public menu again", async () => {
    const res = await restore(restaurantId);
    expect(res.status).toBe(200);

    const res2 = await login(restaurantId);
    expect(res2.status).toBe(200);
    expect(res2.body.access_token).toBeTruthy();

    const menu = await request(app).get(`/api/menu/public?restaurant_id=${restaurantId}`);
    expect(menu.status).toBe(200);
  });

  it("refuses to purge archived tenants while the script is disabled", async () => {
    expect(channelId).toBeTruthy();
    await expect(purgeArchivedTenants(pool, 30)).rejects.toThrow(PURGE_DISABLED_MESSAGE);
    const { rows } = await pool.query("SELECT id FROM restaurants WHERE id = $1", [restaurantId]);
    expect(rows.length).toBe(1);
  });
});
