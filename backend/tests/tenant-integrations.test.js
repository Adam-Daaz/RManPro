"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;
const {
  hashApiKey,
  signWebhook,
  verifyWebhookSignature,
  verifyTenantApiKey,
} = require("../src/services/integrations");

const {
  createOperatorToken,
  deletePlatformOperator,
  provisionTenant,
} = require("./helpers/platform-operator");

let operator;
let operatorToken;

beforeAll(async () => {
  const created = await createOperatorToken(app, { phone: "0500000071", name: "Integrations Operator" });
  operator = created.operator;
  operatorToken = created.token;
});

afterAll(async () => {
  await deletePlatformOperator(operator && operator.id);
  await pool.end();
});

describe("tenant integrations", () => {
  let restaurantId;
  let token;
  let keyId;
  let plaintextKey;
  let webhookSecret;
  let rotatedId;
  let rotatedKey;
  let rotatedSecret;

  const auth = () => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    const res = await provisionTenant(app, operatorToken, {
      name: "Int Cafe",
      adminName: "Int Admin",
      adminPhone: "0500000095",
      adminPassword: "Password@1234",
    });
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
      await pool.query("DELETE FROM audit_log WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]);
    }
  });

  it("creates an API key with scopes and expiry, and rejects bad input", async () => {
    const badScope = await request(app)
      .post("/api/integrations/keys")
      .set(auth())
      .send({ name: "Bad", scopes: ["not.a.scope"] });
    expect(badScope.status).toBe(400);

    const badExpiry = await request(app)
      .post("/api/integrations/keys")
      .set(auth())
      .send({ name: "Bad", scopes: [], expires_at: "2000-01-01T00:00:00Z" });
    expect(badExpiry.status).toBe(400);

    const res = await request(app)
      .post("/api/integrations/keys")
      .set(auth())
      .send({ name: "Test Key", scopes: ["orders.read"] });
    expect(res.status).toBe(201);
    expect(res.body.key).toMatch(/^rk_/);
    keyId = res.body.id;
    plaintextKey = res.body.key;
    webhookSecret = res.body.webhook_secret;
  });

  it("stores only the key hash and lists keys without the plaintext", async () => {
    const { rows } = await pool.query(
      "SELECT key_hash, key_prefix FROM tenant_api_keys WHERE id = $1",
      [keyId]
    );
    expect(rows[0].key_hash).toBe(hashApiKey(plaintextKey));
    expect(rows[0].key_prefix).toBe(plaintextKey.slice(0, 12));

    const listed = await request(app).get("/api/integrations/keys").set(auth());
    expect(listed.status).toBe(200);
    expect(listed.body.keys).toHaveLength(1);
    expect(listed.body.keys[0].key).toBeUndefined();
    expect(listed.body.keys[0].last_used_at).toBeNull();
  });

  it("verifies a key with the required scope and updates last_used_at", async () => {
    const ok = await verifyTenantApiKey(plaintextKey, { scope: "orders.read" });
    expect(ok.ok).toBe(true);
    expect(ok.key.restaurant_id).toBe(restaurantId);

    const wrongScope = await verifyTenantApiKey(plaintextKey, { scope: "menu.write" });
    expect(wrongScope).toMatchObject({ ok: false, reason: "missing_scope" });

    const unknown = await verifyTenantApiKey("rk_does_not_exist", { scope: "orders.read" });
    expect(unknown).toMatchObject({ ok: false, reason: "not_found" });

    const { rows } = await pool.query("SELECT last_used_at FROM tenant_api_keys WHERE id = $1", [keyId]);
    expect(rows[0].last_used_at).toBeTruthy();

    // Expired key is refused.
    const expiring = await request(app)
      .post("/api/integrations/keys")
      .set(auth())
      .send({ name: "Short", scopes: ["orders.read"], expires_at: new Date(Date.now() + 3600000).toISOString() });
    expect(expiring.status).toBe(201);
    await pool.query(
      "UPDATE tenant_api_keys SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [expiring.body.id]
    );
    const expired = await verifyTenantApiKey(expiring.body.key, { scope: "orders.read" });
    expect(expired).toMatchObject({ ok: false, reason: "expired" });
    await request(app).delete(`/api/integrations/keys/${expiring.body.id}`).set(auth());
  });

  it("signs a webhook payload", () => {
    const sig = signWebhook(webhookSecret, { order_id: "123" });
    expect(typeof sig).toBe("string");
    expect(sig.length).toBe(64);
  });

  it("rotates a key, keeps the old webhook secret for a grace period, and audits it", async () => {
    const res = await request(app)
      .post(`/api/integrations/keys/${keyId}/rotate`)
      .set(auth())
      .send({});
    expect(res.status).toBe(201);
    rotatedId = res.body.id;
    rotatedKey = res.body.key;
    rotatedSecret = res.body.webhook_secret;
    expect(rotatedId).not.toBe(keyId);
    expect(res.body.rotated_from).toBe(keyId);
    expect(rotatedKey).not.toBe(plaintextKey);
    expect(rotatedSecret).not.toBe(webhookSecret);

    const old = await verifyTenantApiKey(plaintextKey, { scope: "orders.read" });
    expect(old).toMatchObject({ ok: false, reason: "revoked" });
    const fresh = await verifyTenantApiKey(rotatedKey, { scope: "orders.read" });
    expect(fresh.ok).toBe(true);

    const row = (
      await pool.query(
        `SELECT webhook_secret, previous_webhook_secret, previous_secret_expires_at
           FROM tenant_api_keys WHERE id = $1 AND restaurant_id = $2`,
        [rotatedId, restaurantId]
      )
    ).rows[0];
    const payload = { order_id: "123" };
    expect(verifyWebhookSignature(row, payload, signWebhook(webhookSecret, payload))).toBe(true);
    expect(verifyWebhookSignature(row, payload, signWebhook(rotatedSecret, payload))).toBe(true);
    expect(verifyWebhookSignature(row, payload, "deadbeef")).toBe(false);
    const past = new Date(Date.now() - 60000);
    expect(verifyWebhookSignature({ ...row, previous_secret_expires_at: past }, payload, signWebhook(webhookSecret, payload))).toBe(false);

    const audit = await pool.query(
      `SELECT action FROM audit_log WHERE restaurant_id = $1 ORDER BY created_at, id`,
      [restaurantId]
    );
    const actions = audit.rows.map((r) => r.action);
    expect(actions).toContain("integration.key_created");
    expect(actions).toContain("integration.key_rotated");
  });

  it("revokes a key with DELETE and rejects it afterwards", async () => {
    const res = await request(app)
      .delete(`/api/integrations/keys/${rotatedId}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.revoked).toBe(true);

    const after = await verifyTenantApiKey(rotatedKey, { scope: "orders.read" });
    expect(after).toMatchObject({ ok: false, reason: "revoked" });

    const again = await request(app)
      .post(`/api/integrations/keys/${rotatedId}/revoke`)
      .set(auth());
    expect(again.status).toBe(404);

    const audit = await pool.query(
      "SELECT action FROM audit_log WHERE restaurant_id = $1 AND action = 'integration.key_revoked'",
      [restaurantId]
    );
    expect(audit.rows.length).toBeGreaterThanOrEqual(1);
  });
});
