"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");

jest.mock("../src/services/email", () => ({
  sendEmail: jest.fn().mockResolvedValue({ ok: true }),
}));
const { sendEmail } = require("../src/services/email");

const pool = adminPool;
const createdRestaurants = [];

let phoneSeq = 0;
function newPhone() {
  phoneSeq += 1;
  return "05" + String(Date.now()).slice(-6) + String(phoneSeq).padStart(2, "0");
}

async function signup(body) {
  const res = await request(app).post("/api/tenants/signup").send({
    name: "Verify Cafe",
    adminName: "Verify Admin",
    adminPassword: "Password123!",
    ...body,
  });
  if (res.body && res.body.restaurant_id) createdRestaurants.push(res.body.restaurant_id);
  return res;
}

beforeAll(() => {
  process.env.SELF_SERVE_SIGNUP_ENABLED = "true";
  sendEmail.mockReset();
  sendEmail.mockResolvedValue({ ok: true });
});

afterAll(async () => {
  delete process.env.SELF_SERVE_SIGNUP_ENABLED;
  for (const id of createdRestaurants) {
    await pool.query("DELETE FROM restaurants WHERE id = $1", [id]).catch(() => {});
  }
  await pool.end();
});

describe("self-serve signup defaults (Phase 14)", () => {
  it("creates the default branch, 5 tables and 15% tax when nothing is sent", async () => {
    const phone = newPhone();
    const res = await signup({ adminPhone: phone });
    expect(res.status).toBe(201);
    expect(res.body.verification_required).toBe(false);

    const restaurant = await pool.query(
      "SELECT tax_rate FROM restaurants WHERE id = $1",
      [res.body.restaurant_id]
    );
    expect(Number(restaurant.rows[0].tax_rate)).toBe(0.15);

    const branches = await pool.query(
      "SELECT name FROM branches WHERE restaurant_id = $1",
      [res.body.restaurant_id]
    );
    expect(branches.rows.map((b) => b.name)).toEqual(["Main"]);

    const tables = await pool.query(
      "SELECT table_number, capacity FROM tables WHERE restaurant_id = $1 ORDER BY table_number",
      [res.body.restaurant_id]
    );
    expect(tables.rows).toHaveLength(5);
    expect(tables.rows.map((t) => t.table_number)).toEqual([1, 2, 3, 4, 5]);
    expect(tables.rows.every((t) => t.capacity === 4)).toBe(true);

    const login = await request(app)
      .post("/api/auth/login")
      .send({ phone, password: "Password123!" });
    expect(login.status).toBe(200);
    expect(login.body.user.restaurant.tax_rate).toBe(0.15);
  });

  it("saves the requested tax rate, including 0%, and the requested table count", async () => {
    const phone = newPhone();
    const res = await signup({
      adminPhone: phone,
      tablesCount: 3,
      taxRate: 0,
    });
    expect(res.status).toBe(201);

    const restaurant = await pool.query(
      "SELECT tax_rate FROM restaurants WHERE id = $1",
      [res.body.restaurant_id]
    );
    expect(Number(restaurant.rows[0].tax_rate)).toBe(0);

    const tables = await pool.query(
      "SELECT table_number FROM tables WHERE restaurant_id = $1 ORDER BY table_number",
      [res.body.restaurant_id]
    );
    expect(tables.rows.map((t) => t.table_number)).toEqual([1, 2, 3]);
  });
});

describe("optional email verification (Phase 13)", () => {
  it("sends a token, blocks login until verified, then allows login once", async () => {
    const phone = newPhone();
    const email = `owner-${phone}@example.com`;
    sendEmail.mockClear();

    const res = await signup({ adminPhone: phone, adminEmail: email });
    expect(res.status).toBe(201);
    expect(res.body.verification_required).toBe(true);

    const staff = await pool.query(
      `SELECT email, email_verified, email_verification_token, email_verification_expires
         FROM staff WHERE restaurant_id = $1 AND phone = $2`,
      [res.body.restaurant_id, phone]
    );
    const row = staff.rows[0];
    expect(row.email).toBe(email);
    expect(row.email_verified).toBe(false);
    expect(row.email_verification_token).toMatch(/^[0-9a-f]{64}$/);
    expect(new Date(row.email_verification_expires).getTime()).toBeGreaterThan(Date.now());

    expect(sendEmail).toHaveBeenCalledTimes(1);
    const message = sendEmail.mock.calls[0][1];
    expect(message.to).toBe(email);
    expect(message.text).toContain(row.email_verification_token);

    const blocked = await request(app)
      .post("/api/auth/login")
      .send({ phone, password: "Password123!" });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("email_verification_required");

    const wrong = await request(app)
      .post("/api/tenants/verify-email")
      .send({ token: "not-the-token" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe("invalid_token");

    const verified = await request(app)
      .post("/api/tenants/verify-email")
      .send({ token: row.email_verification_token });
    expect(verified.status).toBe(200);
    expect(verified.body.verified).toBe(true);

    const after = await pool.query(
      `SELECT email_verified, email_verification_token, email_verification_expires
         FROM staff WHERE restaurant_id = $1 AND phone = $2`,
      [res.body.restaurant_id, phone]
    );
    expect(after.rows[0].email_verified).toBe(true);
    expect(after.rows[0].email_verification_token).toBeNull();
    expect(after.rows[0].email_verification_expires).toBeNull();

    const login = await request(app)
      .post("/api/auth/login")
      .send({ phone, password: "Password123!" });
    expect(login.status).toBe(200);

    const reused = await request(app)
      .post("/api/tenants/verify-email")
      .send({ token: row.email_verification_token });
    expect(reused.status).toBe(400);
    expect(reused.body.error.code).toBe("invalid_token");
  });

  it("rejects an expired token", async () => {
    const phone = newPhone();
    const email = `expired-${phone}@example.com`;
    const res = await signup({ adminPhone: phone, adminEmail: email });
    expect(res.status).toBe(201);

    const staff = await pool.query(
      "SELECT id, email_verification_token FROM staff WHERE restaurant_id = $1 AND phone = $2",
      [res.body.restaurant_id, phone]
    );
    const { id, email_verification_token: token } = staff.rows[0];
    await pool.query(
      "UPDATE staff SET email_verification_expires = now() - interval '1 minute' WHERE id = $1",
      [id]
    );

    const verify = await request(app).post("/api/tenants/verify-email").send({ token });
    expect(verify.status).toBe(400);
    expect(verify.body.error.code).toBe("invalid_token");

    const still = await pool.query("SELECT email_verified FROM staff WHERE id = $1", [id]);
    expect(still.rows[0].email_verified).toBe(false);
  });

  it("rejects a malformed email address", async () => {
    const res = await signup({
      adminPhone: newPhone(),
      adminEmail: "not-an-email",
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });
});
