"use strict";

/**
 * Item 9 of the hardening plan: one sync point for a till that was offline.
 *
 * The two halves that have to hold on a real PostgreSQL:
 *   * the catalog delta — what the device must add, reprice or drop, and
 *     nothing it already has;
 *   * the checkout batch — the same queue delivered twice writes one order, a
 *     stale price is reported instead of refused, and one bad entry does not
 *     take the rest of the queue with it.
 */

const crypto = require("node:crypto");
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";

let adminToken;
let managerToken;
let cashierToken;
let categoryId;
let itemId;
let itemPrice;
let controlItemId;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

const catalog = (token, query = "") =>
  request(app).get(`/api/sync/catalog${query}`).set(auth(token));

const sendBatch = (token, body) =>
  request(app).post("/api/sync/orders").set(auth(token)).send(body);

beforeAll(async () => {
  await pool.query("SELECT 1");
  adminToken = await login("0501111111", "Admin@1234");
  managerToken = await login("0502222222", "Admin@1234");
  cashierToken = await login("0503333333", "123456");

  const suffix = String(Date.now()).slice(-6);
  const category = await request(app)
    .post("/api/menu/categories")
    .set(auth(managerToken))
    .send({ name: `مزامنة ${suffix}`, station: "kitchen" });
  expect(category.status).toBe(201);
  categoryId = category.body.category.id;

  const item = await request(app)
    .post("/api/menu/items")
    .set(auth(managerToken))
    .send({ category_id: categoryId, name: `صنف مزامنة ${suffix}`, price: 12.5 });
  expect(item.status).toBe(201);
  itemId = item.body.item.id;
  itemPrice = Number(item.body.item.price);

  // Never touched by the delta tests: proves the delta is not simply "everything".
  const control = await request(app)
    .post("/api/menu/items")
    .set(auth(managerToken))
    .send({ category_id: categoryId, name: `صنف ضابط ${suffix}`, price: 3 });
  expect(control.status).toBe(201);
  controlItemId = control.body.item.id;
});

describe("GET /api/sync/catalog", () => {
  it("returns the whole catalog with a cursor to continue from", async () => {
    const res = await catalog(adminToken);
    expect(res.status).toBe(200);
    expect(res.body.full).toBe(true);
    expect(res.body.truncated).toBe(false);
    expect(Array.isArray(res.body.categories)).toBe(true);
    expect(Array.isArray(res.body.items)).toBe(true);
    expect(Array.isArray(res.body.modifier_groups)).toBe(true);
    expect(Array.isArray(res.body.modifiers)).toBe(true);
    expect(Array.isArray(res.body.item_modifier_groups)).toBe(true);

    const mine = res.body.categories.find((c) => c.id === categoryId);
    expect(mine).toBeTruthy();
    expect(mine.updated_at).toBeTruthy();

    const item = res.body.items.find((i) => i.id === itemId);
    expect(item).toBeTruthy();
    expect(item.updated_at).toBeTruthy();
    expect(item.is_active).toBe(true);

    expect(Number.isNaN(new Date(res.body.next_since).getTime())).toBe(false);
  });

  it("sends only what changed since the cursor, not the whole catalog", async () => {
    const before = await catalog(adminToken);
    const since = before.body.next_since;

    // A price change is the case the till must see before it takes an order.
    const repriced = await request(app)
      .patch(`/api/menu/items/${itemId}`)
      .set(auth(managerToken))
      .send({ price: 15 });
    expect(repriced.status).toBe(200);

    const delta = await catalog(adminToken, `?since=${encodeURIComponent(since)}`);
    expect(delta.status).toBe(200);
    expect(delta.body.full).toBe(false);

    const ids = delta.body.items.map((i) => i.id);
    expect(ids).toContain(itemId);
    expect(ids).not.toContain(controlItemId);

    const changed = delta.body.items.find((i) => i.id === itemId);
    expect(Number(changed.price)).toBe(15);
    itemPrice = 15;
  });

  it("carries a removed item as inactive so the till knows to drop it", async () => {
    const before = await catalog(adminToken);
    const since = before.body.next_since;

    const created = await request(app)
      .post("/api/menu/items")
      .set(auth(managerToken))
      .send({ category_id: categoryId, name: `صنف يُحذف ${Date.now()}`, price: 7 });
    expect(created.status).toBe(201);
    const doomedId = created.body.item.id;

    const removed = await request(app)
      .delete(`/api/menu/items/${doomedId}`)
      .set(auth(managerToken));
    expect(removed.status).toBe(200);

    const delta = await catalog(adminToken, `?since=${encodeURIComponent(since)}`);
    const gone = delta.body.items.find((i) => i.id === doomedId);
    expect(gone).toBeTruthy();
    expect(gone.is_active).toBe(false);
    expect(gone.is_available).toBe(false);
  });

  it("refuses a cursor that is not a timestamp", async () => {
    const res = await catalog(adminToken, "?since=yesterday");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });
});

describe("POST /api/sync/orders", () => {
  it("applies a queued checkout and records it once", async () => {
    const clientUuid = crypto.randomUUID();
    const batchId = crypto.randomUUID();
    const body = {
      batch_id: batchId,
      orders: [
        {
          client_uuid: clientUuid,
          items: [{ menu_item_id: itemId, quantity: 2, unit_price: itemPrice }],
        },
      ],
    };

    const first = await sendBatch(cashierToken, body);
    expect(first.status).toBe(200);
    expect(first.body.replayed).toBe(false);
    expect(first.body.summary.created).toBe(1);
    const result = first.body.results[0];
    expect(result.status).toBe("created");
    expect(result.warnings).toEqual([]);

    const stored = await pool.query(
      "SELECT count(*)::int AS n FROM orders WHERE restaurant_id = $1 AND client_uuid = $2",
      [RESTAURANT, clientUuid]
    );
    expect(stored.rows[0].n).toBe(1);

    const lines = await pool.query(
      "SELECT qty, unit_price FROM order_items WHERE order_id = $1",
      [result.order_id]
    );
    expect(lines.rows.length).toBe(1);
    expect(Number(lines.rows[0].qty)).toBe(2);
    expect(Number(lines.rows[0].unit_price)).toBe(itemPrice);

    // The same batch again, exactly as a retrying device would send it.
    const second = await sendBatch(cashierToken, body);
    expect(second.status).toBe(200);
    expect(second.body.replayed).toBe(true);
    expect(second.body.results[0].order_id).toBe(result.order_id);

    const after = await pool.query(
      "SELECT count(*)::int AS n FROM orders WHERE restaurant_id = $1 AND client_uuid = $2",
      [RESTAURANT, clientUuid]
    );
    expect(after.rows[0].n).toBe(1);
  });

  it("treats the same checkout in a new batch as a duplicate, not a second sale", async () => {
    const clientUuid = crypto.randomUUID();
    const order = {
      client_uuid: clientUuid,
      items: [{ menu_item_id: itemId, quantity: 1, unit_price: itemPrice }],
    };

    const first = await sendBatch(adminToken, { batch_id: crypto.randomUUID(), orders: [order] });
    expect(first.body.results[0].status).toBe("created");

    const again = await sendBatch(adminToken, { batch_id: crypto.randomUUID(), orders: [order] });
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(false);
    expect(again.body.results[0].status).toBe("duplicate");
    expect(again.body.results[0].order_id).toBe(first.body.results[0].order_id);

    const count = await pool.query(
      "SELECT count(*)::int AS n FROM orders WHERE restaurant_id = $1 AND client_uuid = $2",
      [RESTAURANT, clientUuid]
    );
    expect(count.rows[0].n).toBe(1);
  });

  it("bills the live price and reports a stale one instead of refusing the sale", async () => {
    const clientUuid = crypto.randomUUID();
    const stalePrice = 9.99;
    const live = await pool.query("SELECT price FROM menu_items WHERE id = $1", [itemId]);
    itemPrice = Number(live.rows[0].price);

    const res = await sendBatch(adminToken, {
      batch_id: crypto.randomUUID(),
      orders: [
        {
          client_uuid: clientUuid,
          items: [{ menu_item_id: itemId, quantity: 1, unit_price: stalePrice, expected_unit_price: stalePrice }],
        },
      ],
    });

    expect(res.status).toBe(200);
    const result = res.body.results[0];
    expect(result.status).toBe("created");
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].code).toBe("price_mismatch");
    expect(result.warnings[0].client_price).toBe(stalePrice);
    expect(result.warnings[0].server_price).toBe(itemPrice);

    const line = await pool.query(
      "SELECT unit_price FROM order_items WHERE order_id = $1",
      [result.order_id]
    );
    expect(Number(line.rows[0].unit_price)).toBe(itemPrice);
  });

  it("reports one bad entry as a conflict and still writes the good ones", async () => {
    const goodUuid = crypto.randomUUID();
    const res = await sendBatch(adminToken, {
      batch_id: crypto.randomUUID(),
      orders: [
        {
          client_uuid: crypto.randomUUID(),
          items: [{ menu_item_id: crypto.randomUUID(), quantity: 1, unit_price: 10 }],
        },
        {
          client_uuid: goodUuid,
          items: [{ menu_item_id: itemId, quantity: 1, unit_price: itemPrice }],
        },
      ],
    });

    expect(res.status).toBe(200);
    expect(res.body.summary.conflicts).toBe(1);
    expect(res.body.summary.created).toBe(1);
    expect(res.body.results[0].status).toBe("conflict");
    expect(res.body.results[0].code).toBe("validation_error");
    expect(res.body.results[1].status).toBe("created");
    expect(res.body.results[1].client_uuid).toBe(goodUuid);
  });

  it("does not sell a dine-in order with no table", async () => {
    const res = await sendBatch(adminToken, {
      batch_id: crypto.randomUUID(),
      orders: [
        {
          client_uuid: crypto.randomUUID(),
          order_type: "dine_in",
          items: [{ menu_item_id: itemId, quantity: 1, unit_price: itemPrice }],
        },
      ],
    });

    expect(res.status).toBe(200);
    expect(res.body.results[0].status).toBe("conflict");
    expect(res.body.results[0].message).toMatch(/table_id/);
  });

  it("rejects a malformed batch before writing anything", async () => {
    const res = await sendBatch(adminToken, {
      batch_id: "not-a-uuid",
      orders: [{ client_uuid: "nope", items: [] }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });
});

// Close the shared pool so Jest does not warn about an open handle.
afterAll(async () => {
  await pool.end();
});
