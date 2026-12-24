"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let secret;
let adminId;
let adminPhone;

// These tests turn MFA on for the account they log in with. They must not use
// the seeded admin (0501111111): another test file signing in at the same time
// would get 401 mfa_required while this file runs in parallel.
beforeAll(async () => {
  await pool.query("SELECT 1");
  const seed = await pool.query("SELECT restaurant_id, password_hash FROM staff WHERE phone = '0501111111'");
  adminPhone = "05" + String(Math.floor(Math.random() * 100000000)).padStart(8, "0");
  const created = await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at, is_active)
     VALUES ($1, 'مدير اختبار التحقق بخطوتين', $2, 'admin', $3, 9000, now(), TRUE)
     RETURNING id`,
    [seed.rows[0].restaurant_id, adminPhone, seed.rows[0].password_hash]
  );
  adminId = created.rows[0].id;
  const login = await request(app).post("/api/auth/login").send({ phone: adminPhone, password: "Admin@1234" });
  if (login.status !== 200) throw new Error(`login failed for the mfa admin: ${login.status}`);
  token = login.body.access_token;
});

afterAll(async () => {
  await pool.query("DELETE FROM staff WHERE id = $1", [adminId]);
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("MFA and devices", () => {
  it("enrolls and stores an encrypted secret", async () => {
    const res = await request(app).post("/api/auth/mfa/enroll").set(auth());
    expect(res.status).toBe(200);
    secret = res.body.secret;
    expect(secret).toBeTruthy();
    const row = await pool.query("SELECT mfa_secret, mfa_enabled FROM staff WHERE id = $1", [adminId]);
    expect(row.rows[0].mfa_secret).not.toBe(secret);
    expect(row.rows[0].mfa_enabled).toBe(false);
  });

  it("verifies enrollment and returns recovery codes", async () => {
    const mfa = require("../src/services/mfa");
    const code = mfa.totpCode(secret);
    const res = await request(app).post("/api/auth/mfa/verify").set(auth()).send({ code });
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.recovery_codes)).toBe(true);
    const row = await pool.query("SELECT mfa_enabled FROM staff WHERE id = $1", [adminId]);
    expect(row.rows[0].mfa_enabled).toBe(true);
  });

  it("requires mfa code on login", async () => {
    const res = await request(app).post("/api/auth/login").send({ phone: adminPhone, password: "Admin@1234", device_id: "dev-a" });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("mfa_required");
  });

  it("logs in with a valid mfa code and registers the device", async () => {
    const mfa = require("../src/services/mfa");
    const code = mfa.totpCode(secret);
    const res = await request(app).post("/api/auth/login").send({ phone: adminPhone, password: "Admin@1234", mfa_code: code, device_id: "dev-a", device_name: "Device A" });
    expect(res.status).toBe(200);
    expect(res.body.access_token).toBeTruthy();

    const devices = await request(app).get("/api/auth/devices").set(auth());
    expect(devices.status).toBe(200);
    expect(devices.body.devices.some((d) => d.device_id === "dev-a")).toBe(true);
  });

  it("rejects login from a revoked device", async () => {
    const dev = await pool.query("SELECT id FROM staff_devices WHERE device_id='dev-a' AND staff_id = $1", [adminId]);
    await request(app).delete(`/api/auth/devices/${dev.rows[0].id}`).set(auth());
    const mfa = require("../src/services/mfa");
    const code = mfa.totpCode(secret);
    const res = await request(app).post("/api/auth/login").send({ phone: adminPhone, password: "Admin@1234", mfa_code: code, device_id: "dev-a" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("device_revoked");
  });

  it("disables mfa with password and code", async () => {
    // re-enable a device first not needed
    const mfa = require("../src/services/mfa");
    const code = mfa.totpCode(secret);
    const res = await request(app).post("/api/auth/mfa/disable").set(auth()).send({ password: "Admin@1234", code });
    expect(res.status).toBe(200);
    const row = await pool.query("SELECT mfa_enabled, mfa_secret FROM staff WHERE id = $1", [adminId]);
    expect(row.rows[0].mfa_enabled).toBe(false);
    expect(row.rows[0].mfa_secret).toBeNull();
  });
});
