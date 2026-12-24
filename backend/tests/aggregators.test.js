"use strict";

/**
 * Atlas phase 10 — aggregator intake.
 *
 * A channel key names the restaurant, the menu map turns the partner's item
 * code into our menu item, and the same partner order id never makes a second
 * bill. A status change queues a push, and the worker sends it to the webhook.
 */

const http = require("node:http");
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const { pushPending } = require("../src/controllers/aggregators");

let managerToken;
let restaurantId;
let menuItemId;
let categoryId;
let channelKey;
let channelId;
let orderId;
let webhookServer;
let webhookUrl;
const webhookCalls = [];

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  managerToken = await login("0502222222", "Admin@1234");
  const staff = await pool.query("SELECT restaurant_id FROM staff WHERE phone = $1", [
    "0502222222",
  ]);
  restaurantId = staff.rows[0].restaurant_id;

  const suffix = String(Date.now()).slice(-6);
  const category = await request(app)
    .post("/api/menu/categories")
    .set(auth(managerToken))
    .send({ name: `فئة تجميع ${suffix}`, station: "kitchen" });
  expect(category.status).toBe(201);
  categoryId = category.body.category.id;

  const item = await request(app)
    .post("/api/menu/items")
    .set(auth(managerToken))
    .send({ category_id: categoryId, name: `صنف تجميع ${suffix}`, price: 20 });
  expect(item.status).toBe(201);
  menuItemId = item.body.item.id;

  webhookServer = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      webhookCalls.push({ url: req.url, body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise((resolve) => webhookServer.listen(0, "127.0.0.1", resolve));
  webhookUrl = `http://127.0.0.1:${webhookServer.address().port}/status`;
});

afterAll(async () => {
  if (orderId) {
    // The status log is append-only; lift its guard only to remove this test's
    // rows and free the foreign key on orders.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL rman.allow_log_purge = 'on'");
      await client.query(
        "DELETE FROM aggregator_status_pushes WHERE aggregator_order_id IN (SELECT id FROM aggregator_orders WHERE order_id = $1)",
        [orderId]
      );
      await client.query("DELETE FROM aggregator_orders WHERE order_id = $1", [orderId]);
      await client.query("DELETE FROM order_item_status_log WHERE order_id = $1", [orderId]);
      await client.query("DELETE FROM order_status_log WHERE order_id = $1", [orderId]);
      await client.query("DELETE FROM order_items WHERE order_id = $1", [orderId]);
      await client.query("DELETE FROM orders WHERE id = $1", [orderId]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
  if (channelId) {
    await pool.query("DELETE FROM aggregator_menu_map WHERE channel_id = $1", [channelId]);
    await pool.query("DELETE FROM aggregator_channels WHERE id = $1", [channelId]);
  }
  if (menuItemId) await pool.query("DELETE FROM menu_items WHERE id = $1", [menuItemId]);
  if (categoryId) await pool.query("DELETE FROM categories WHERE id = $1", [categoryId]);
  if (webhookServer) await new Promise((resolve) => webhookServer.close(resolve));
  await pool.end();
});

describe("aggregator intake", () => {
  it("creates a channel once and shows the key only there", async () => {
    const res = await request(app)
      .post("/api/aggregators")
      .set(auth(managerToken))
      .send({ provider: "jahez", webhook_url: webhookUrl, webhook_token: "secret" });
    expect(res.status).toBe(201);
    expect(res.body.api_key).toMatch(/^rman_/u);
    channelKey = res.body.api_key;
    channelId = res.body.channel.id;

    const list = await request(app).get("/api/aggregators").set(auth(managerToken));
    expect(list.status).toBe(200);
    const found = list.body.channels.find((c) => c.id === channelId);
    expect(found).toBeTruthy();
    expect(found.api_key_hash).toBeUndefined();
    expect(found.api_key).toBeUndefined();
  });

  it("maps a partner item code to a menu item", async () => {
    const res = await request(app)
      .put(`/api/aggregators/${channelId}/map`)
      .set(auth(managerToken))
      .send({ external_item_id: "JZ-1", menu_item_id: menuItemId });
    expect(res.status).toBe(200);
    expect(res.body.map.external_item_id).toBe("JZ-1");

    const listed = await request(app)
      .get(`/api/aggregators/${channelId}/map`)
      .set(auth(managerToken));
    expect(listed.status).toBe(200);
    expect(listed.body.items).toHaveLength(1);
    expect(listed.body.items[0].item_name).toBeTruthy();
  });

  it("takes one partner order once and bills it at the menu price", async () => {
    // No partner price: the mapped menu price (20) is used.
    const body = {
      external_order_id: "JZ-1001",
      customer_name: "سالم",
      items: [{ external_item_id: "JZ-1", quantity: 2 }],
    };
    const first = await request(app)
      .post("/api/aggregators/jahez/orders")
      .set("x-api-key", channelKey)
      .send(body);
    expect(first.status).toBe(201);
    orderId = first.body.order_id;

    const row = await pool.query(
      "SELECT order_type, grand_total FROM orders WHERE id = $1",
      [orderId]
    );
    expect(row.rows[0].order_type).toBe("delivery");
    expect(Number(row.rows[0].grand_total)).toBeGreaterThanOrEqual(40);

    const again = await request(app)
      .post("/api/aggregators/jahez/orders")
      .set("x-api-key", channelKey)
      .send(body);
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBe(true);
    expect(again.body.order_id).toBe(orderId);
  });

  it("refuses an unmapped item and a wrong key", async () => {
    const unmapped = await request(app)
      .post("/api/aggregators/jahez/orders")
      .set("x-api-key", channelKey)
      .send({ external_order_id: "JZ-1002", items: [{ external_item_id: "JZ-9", quantity: 1 }] });
    expect(unmapped.status).toBe(400);
    expect(unmapped.body.error.code).toBe("unmapped_items");

    const wrongKey = await request(app)
      .post("/api/aggregators/jahez/orders")
      .set("x-api-key", "rman_nope")
      .send({ external_order_id: "JZ-1003", items: [{ external_item_id: "JZ-1", quantity: 1 }] });
    expect(wrongKey.status).toBe(401);
  });

  it("queues the status change and pushes it to the webhook", async () => {
    const changed = await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set(auth(managerToken))
      .send({ status: "confirmed", source: "pos" });
    expect(changed.status).toBe(200);

    let pending = null;
    for (let i = 0; i < 20 && !pending; i += 1) {
      const rows = await pool.query(
        "SELECT status FROM aggregator_status_pushes WHERE aggregator_order_id = (SELECT id FROM aggregator_orders WHERE order_id = $1) AND pushed_at IS NULL",
        [orderId]
      );
      if (rows.rows.length > 0) pending = rows.rows[0];
      else await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(pending).toBeTruthy();
    expect(pending.status).toBe("confirmed");

    const sent = await pushPending(restaurantId);
    expect(sent.sent).toBeGreaterThanOrEqual(1);
    const call = webhookCalls.find((c) => c.body.includes("JZ-1001"));
    expect(call).toBeTruthy();
    expect(JSON.parse(call.body).status).toBe("confirmed");

    const after = await pool.query(
      "SELECT pushed_at FROM aggregator_status_pushes WHERE aggregator_order_id = (SELECT id FROM aggregator_orders WHERE order_id = $1)",
      [orderId]
    );
    expect(after.rows.every((r) => r.pushed_at !== null)).toBe(true);
  });
});
