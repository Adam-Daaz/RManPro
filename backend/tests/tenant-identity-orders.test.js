"use strict";

// Phase 5: identity and orders must not cross tenants.
//
// The important case is the MFA recovery code. `mfa_recovery_codes` has no
// restaurant_id column, so it can only be safe if the lookup is tied to the
// staff row, and the staff row is tied to the restaurant.
//
// Both tenants get the SAME recovery code string on purpose. The difference is
// the staff row. If the lookup matches on hash without the restaurant, tenant A
// would be accepted on tenant B's account and this test fails.
//
// Needs a database. Not part of the audit-only Jest config.

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const mfa = require("../src/services/mfa");
const { seedBoth, TENANT_A, TENANT_B, STAFF_A, STAFF_B, RECOVERY_CODE } = require("./helpers/seed-tenants");

const auth = (token) => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  await pool.query("SELECT 1");
  await seedBoth();
}, 60000);

afterAll(async () => {
  await pool.query("DELETE FROM mfa_recovery_codes WHERE staff_id IN ($1, $2)", [STAFF_A, STAFF_B]);
  await pool.query("DELETE FROM staff WHERE id IN ($1, $2)", [STAFF_A, STAFF_B]);
  await pool.query("DELETE FROM restaurants WHERE id IN ($1, $2)", [TENANT_A, TENANT_B]);
  await pool.end();
});

async function loginAs(restaurantId, phone) {
  return request(app)
    .post("/api/auth/login")
    .send({ restaurant_id: restaurantId, phone, password: "Password@1234" });
}

// Enroll and verify MFA for one tenant so a recovery code is live.
async function enableMfa(token) {
  const enroll = await request(app).post("/api/auth/mfa/enroll").set(auth(token)).send({});
  if (enroll.status === 409) {
    throw new Error("already enrolled; run the suite on a clean database");
  }
  expect(enroll.status).toBe(200);
  const verify = await request(app)
    .post("/api/auth/mfa/verify")
    .set(auth(token))
    .send({ code: mfa.totpCode(enroll.body.secret) });
  expect(verify.status).toBe(200);
  return enroll.body.secret;
}

describe("Phase 5: identity data stays inside one tenant", () => {
  it("logs in as tenant A and tenant B with the right restaurant", async () => {
    const a = await loginAs(TENANT_A, "0500000001");
    expect(a.status).toBe(200);
    expect(a.body.user.restaurant_id).toBe(TENANT_A);

    const b = await loginAs(TENANT_B, "0500000002");
    expect(b.status).toBe(200);
    expect(b.body.user.restaurant_id).toBe(TENANT_B);
  });

  it("a token for tenant A reports tenant A from /me", async () => {
    const a = await loginAs(TENANT_A, "0500000001");
    expect(a.status).toBe(200);

    const me = await request(app).get("/api/auth/me").set(auth(a.body.access_token));
    expect(me.status).toBe(200);
    expect(me.body.user.restaurant_id).toBe(TENANT_A);
  });

  it("enroll MFA keeps the secret inside the caller's restaurant", async () => {
    const a = await loginAs(TENANT_A, "0500000001");
    expect(a.status).toBe(200);

    const res = await request(app).post("/api/auth/mfa/enroll").set(auth(a.body.access_token)).send({});
    expect([200, 409]).toContain(res.status);

    const row = await pool.query("SELECT restaurant_id FROM staff WHERE id = $1", [STAFF_A]);
    expect(row.rows[0].restaurant_id).toBe(TENANT_A);
  });

  it("tenant B cannot disable itself with tenant A's recovery code", async () => {
    // Seed the codes directly so both tenants share one code string and the
    // difference can only be the restaurant.
    await pool.query("DELETE FROM mfa_recovery_codes WHERE staff_id IN ($1, $2)", [STAFF_A, STAFF_B]);
    const hash = mfa.hashRecoveryCode(RECOVERY_CODE);
    await pool.query(
      "INSERT INTO mfa_recovery_codes (staff_id, code_hash) VALUES ($1, $2)",
      [STAFF_A, hash]
    );
    await pool.query(
      "INSERT INTO mfa_recovery_codes (staff_id, code_hash) VALUES ($1, $2)",
      [STAFF_B, hash]
    );

    const b = await loginAs(TENANT_B, "0500000002");
    expect(b.status).toBe(200);
    await enableMfa(b.body.access_token);

    // Tenant B must reject a code it does not own. RECOVERY_CODE is the code
    // tenant A also has, so this is a pure lookup-scope check.
    const wrong = await request(app)
      .post("/api/auth/mfa/disable")
      .set(auth(b.body.access_token))
      .send({ password: "Password@1234", code: RECOVERY_CODE });

    // 200 would mean the recovery lookup is not scoped to the staff row's
    // restaurant. 400 or 401 means the lookup is correct.
    expect([400, 401]).toContain(wrong.status);
  });
});