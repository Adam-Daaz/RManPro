"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;
const { hashApiKey, signWebhook } = require("../src/services/integrations");

const SECRET = "test-provision-secret";

beforeAll(() => {
  process.env.TENANT_PROVISION_SECRET = SECRET;
});

afterAll(async () => {
  await pool.end();
});

describe("tenant integrations", () => {
  let restaurantId;
  let token;
  let keyId;
  let plaintextKey;
  let webhookSecret;

  beforeAll(async () => {
    const res = await request(app)
      .post("/api/tenants")
      .set("x-tenant-provision-secret", SECRET)
      .send({ name: "Int Cafe", adminName: "Int Admin", adminPhone: "0500000095", adminPassword: "Password@1234" });
    restaurantId = res.body.restaurant_id;
    const login = await request(app)
      .post("/api/auth/login")
      .send({ restaurant_id: restaurantId, phone: "0500000095", password: "Password@1234" });
    token = login.body.access_token;
  });

  afterAll(async () => {
    if (restaurantId) {
      await pool.query("DELETE FROM tenant_api_keys WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM refresh_tokens WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]);
    }
  });

  it("creates an API key and returns it once", async () => {
    const res = await request(app)
      .post("/api/integrations/keys")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: "Test Key", scopes: ["orders.read"] });
    expect(res.status).toBe(201);
    keyId = res.body.id;
    plaintextKey = res.body.key;
    webhookSecret = res.body.webhook_secret;
    expect(plaintextKey).toMatch(/^rk_/);
  });

  it("stores only the key hash", async () => {
    const { rows } = await pool.query("SELECT key_hash, key_prefix FROM tenant_api_keys WHERE id = $1", [keyId]);
    expect(rows[0].key_hash).toBe(hashApiKey(plaintextKey));
    expect(rows[0].key_prefix).toBe(plaintextKey.slice(0, 12));
  });

  it("lists keys without the plaintext", async () => {
    const res = await request(app)
      .get("/api/integrations/keys")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.keys.length).toBe(1);
    expect(res.body.keys[0].key).toBeUndefined();
  });

  it("signs a webhook payload", () => {
    const sig = signWebhook(webhookSecret, { order_id: "123" });
    expect(typeof sig).toBe("string");
    expect(sig.length).toBe(64);
  });

  it("revokes a key", async () => {
    const res = await request(app)
      .post(`/api/integrations/keys/${keyId}/revoke`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.revoked).toBe(true);
  });
});
