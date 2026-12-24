"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const { decryptSecret } = require("../src/services/mfa");

let adminToken;
let cashierToken;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const adminLogin = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (adminLogin.status !== 200) throw new Error("admin login failed");
  adminToken = adminLogin.body.access_token;

  const cashierLogin = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0503333333", password: "123456" });
  if (cashierLogin.status === 200) cashierToken = cashierLogin.body.access_token;
});

afterAll(async () => {
  // Clean up any stored SMTP settings so tests do not leak state.
  await pool.query("UPDATE restaurants SET settings = '{}'::jsonb");
  await pool.end();
});

const adminAuth = () => ({ Authorization: `Bearer ${adminToken}` });

describe("settings smtp", () => {
  it("requires authentication", async () => {
    const res = await request(app).get("/api/settings/smtp");
    expect(res.status).toBe(401);
  });

  it("requires admin role", async () => {
    if (!cashierToken) return;
    const res = await request(app)
      .get("/api/settings/smtp")
      .set({ Authorization: `Bearer ${cashierToken}` });
    expect(res.status).toBe(403);
  });

  it("returns empty config initially", async () => {
    const res = await request(app).get("/api/settings/smtp").set(adminAuth());
    expect(res.status).toBe(200);
    expect(res.body.smtp).toBeDefined();
    expect(res.body.smtp.has_password).toBe(false);
  });

  it("saves settings and never returns the password", async () => {
    const save = await request(app)
      .patch("/api/settings/smtp")
      .set(adminAuth())
      .send({
        smtp: {
          enabled: true,
          host: "smtp.example.com",
          port: 587,
          secure: false,
          user: "alice",
          password: "super-secret",
          from: "noreply@example.com",
        },
      });
    expect(save.status).toBe(200);
    expect(save.body.smtp.host).toBe("smtp.example.com");
    expect(save.body.smtp.port).toBe(587);
    expect(save.body.smtp.has_password).toBe(true);
    expect(save.body.smtp.password).toBeUndefined();
    expect(save.body.smtp.password_encrypted).toBeUndefined();

    const get = await request(app).get("/api/settings/smtp").set(adminAuth());
    expect(get.status).toBe(200);
    expect(get.body.smtp.has_password).toBe(true);
    expect(get.body.smtp.password).toBeUndefined();

    // Verify the password was stored encrypted and is recoverable.
    const row = await pool.query("SELECT settings FROM restaurants WHERE id = 'a0000000-0000-0000-0000-000000000001'");
    const enc = row.rows[0].settings.smtp.password_encrypted;
    expect(typeof enc).toBe("string");
    expect(decryptSecret(enc)).toBe("super-secret");
  });

  it("keeps the stored password when none is supplied", async () => {
    const save = await request(app)
      .patch("/api/settings/smtp")
      .set(adminAuth())
      .send({
        smtp: {
          enabled: false,
          host: "smtp2.example.com",
          port: 465,
          secure: true,
          user: "bob",
          from: "bob@example.com",
        },
      });
    expect(save.status).toBe(200);
    expect(save.body.smtp.has_password).toBe(true);

    const row = await pool.query("SELECT settings FROM restaurants WHERE id = 'a0000000-0000-0000-0000-000000000001'");
    expect(decryptSecret(row.rows[0].settings.smtp.password_encrypted)).toBe("super-secret");
    expect(row.rows[0].settings.smtp.host).toBe("smtp2.example.com");
  });

  it("rejects a non-numeric or out-of-range port", async () => {
    const res = await request(app)
      .patch("/api/settings/smtp")
      .set(adminAuth())
      .send({ smtp: { host: "smtp.example.com", port: "not-a-port" } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");

    const outOfRange = await request(app)
      .patch("/api/settings/smtp")
      .set(adminAuth())
      .send({ smtp: { port: 70000 } });
    expect(outOfRange.status).toBe(400);
  });

  it("rejects a from value that is not an email address", async () => {
    const res = await request(app)
      .patch("/api/settings/smtp")
      .set(adminAuth())
      .send({ smtp: { from: "not-an-address" } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });
});