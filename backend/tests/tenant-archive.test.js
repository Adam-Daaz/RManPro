"use strict";

const fs = require("node:fs");
const os = require("node:os");
const { Client } = require("pg");
const path = require("node:path");
const crypto = require("node:crypto");
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;
const { purgeArchivedTenants } = require("../scripts/purge-archived-tenants");
const {
  createOperatorToken,
  deletePlatformOperator,
  provisionTenant,
} = require("./helpers/platform-operator");

const PHONE = "0500000094";
const PASSWORD = "Password@1234";

let operator;
let operatorToken;
const auth = () => ({ Authorization: `Bearer ${operatorToken}` });

function hashKey(key) {
  return crypto.createHash("sha256").update(String(key)).digest("hex");
}

async function archive(restaurantId) {
  return request(app).post(`/api/tenants/${restaurantId}/archive`).set(auth());
}

async function restore(restaurantId) {
  return request(app).post(`/api/tenants/${restaurantId}/restore`).set(auth());
}

async function login(restaurantId) {
  return request(app)
    .post("/api/auth/login")
    .send({ restaurant_id: restaurantId, phone: PHONE, password: PASSWORD });
}

beforeAll(async () => {
  const created = await createOperatorToken(app, { phone: "0500000078", name: "Archive Operator" });
  operator = created.operator;
  operatorToken = created.token;
});

afterAll(async () => {
  await deletePlatformOperator(operator && operator.id);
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
    const res = await provisionTenant(app, operatorToken, {
      name: "Archive Cafe",
      adminName: "Archive Admin",
      adminPhone: PHONE,
      adminPassword: PASSWORD,
    });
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
    await pool.query("DELETE FROM tenant_purge_log WHERE purged_restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM audit_log WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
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

  it("works when called with a connected pg Client like the CLI", async () => {
    const id = "c3000000-0000-4000-8000-0000000000c9";
    const client = new Client({
      connectionString: process.env.DATABASE_URL_MIGRATE || process.env.DATABASE_URL,
    });
    await client.connect();
    const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), "rman-purge-client-"));
    try {
      await pool.query(
        `INSERT INTO restaurants (id, name, phone, archived_at)
         VALUES ($1, 'Purge Client Cafe', '0500000994', now() - interval '40 days')
         ON CONFLICT (id) DO UPDATE SET archived_at = EXCLUDED.archived_at`,
        [id]
      );
      const result = await purgeArchivedTenants(client, {
        days: 30,
        execute: true,
        approvedBy: "Drill",
        backupDir,
      });
      const entry = result.purged.find((p) => p.restaurant_id === id);
      expect(entry).toBeTruthy();
      expect(fs.existsSync(entry.backup_file)).toBe(true);
      const left = await pool.query("SELECT 1 FROM restaurants WHERE id = $1", [id]);
      expect(left.rows).toHaveLength(0);
    } finally {
      await client.end().catch(() => {});
      await pool.query("DELETE FROM tenant_purge_log WHERE purged_restaurant_id = $1", [id]).catch(() => {});
      await pool.query("DELETE FROM restaurants WHERE id = $1", [id]).catch(() => {});
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
  });

  it("purges only archived tenants past retention, with approver and backup", async () => {
    expect(channelId).toBeTruthy();

    // Active tenant: not a candidate.
    const dry = await purgeArchivedTenants(pool, { days: 30, execute: false });
    expect(dry.dry_run).toBe(true);
    expect(dry.candidates.some((c) => c.id === restaurantId)).toBe(false);

    await archive(restaurantId);

    // Execute needs a named approver.
    await expect(
      purgeArchivedTenants(pool, { days: 30, execute: true, approvedBy: "" })
    ).rejects.toThrow(/approvedBy/);

    // Freshly archived tenant is still inside the retention window.
    const tooSoon = await purgeArchivedTenants(pool, {
      days: 30,
      execute: true,
      approvedBy: "Policy Owner",
      backupDir: fs.mkdtempSync(path.join(os.tmpdir(), "rman-purge-")),
    });
    expect(tooSoon.purged.some((p) => p.restaurant_id === restaurantId)).toBe(false);

    await pool.query(
      "UPDATE restaurants SET archived_at = now() - interval '31 days' WHERE id = $1",
      [restaurantId]
    );
    const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), "rman-purge-"));
    try {
      const result = await purgeArchivedTenants(pool, {
        days: 30,
        execute: true,
        approvedBy: "Policy Owner",
        backupDir,
      });
      const entry = result.purged.find((p) => p.restaurant_id === restaurantId);
      expect(entry).toBeTruthy();
      expect(fs.existsSync(entry.backup_file)).toBe(true);
      const backup = JSON.parse(fs.readFileSync(entry.backup_file, "utf8"));
      expect(backup.tables.restaurants).toHaveLength(1);
      expect(backup.tables.staff.length).toBeGreaterThan(0);

      const left = await pool.query("SELECT 1 FROM restaurants WHERE id = $1", [restaurantId]);
      expect(left.rows).toHaveLength(0);
      const log = await pool.query(
        "SELECT approved_by, backup_file FROM tenant_purge_log WHERE purged_restaurant_id = $1",
        [restaurantId]
      );
      expect(log.rows).toHaveLength(1);
      expect(log.rows[0].approved_by).toBe("Policy Owner");
      expect(log.rows[0].backup_file).toBe(entry.backup_file);
    } finally {
      await pool.query("DELETE FROM tenant_purge_log WHERE purged_restaurant_id = $1", [restaurantId]);
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
  });
});
