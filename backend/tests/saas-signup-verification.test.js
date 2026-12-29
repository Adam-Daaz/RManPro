"use strict";

const crypto = require("node:crypto");
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");

jest.mock("../src/services/email", () => ({
  sendEmail: jest.fn().mockResolvedValue({ ok: true }),
  platformSmtpConfig: jest.fn(() => ({ host: "smtp.test" })),
}));
const { sendEmail } = require("../src/services/email");

const pool = adminPool;
const createdRestaurants = [];
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
// The mail carries the plain token; the database keeps only its hash.
// Default is the most recent send, so a test does not depend on call order.
function tokenFromCall(index = -1) {
  const calls = sendEmail.mock.calls;
  const message = calls[index < 0 ? calls.length + index : index][1];
  const match = /Code: ([0-9a-f]{64})/.exec(message.text);
  if (!match) throw new Error("no verification code in the mail");
  return match[1];
}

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
    const plainToken = tokenFromCall();
    expect(message.text).toContain(plainToken);
    // The database stores the hash, not the token from the mail.
    expect(row.email_verification_token).toBe(sha256(plainToken));
    expect(row.email_verification_token).not.toBe(plainToken);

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
      .send({ token: plainToken });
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
      .send({ token: plainToken });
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
    const { id } = staff.rows[0];
    // Try the plain token from the mail; the stored value is only its hash.
    const token = tokenFromCall();
    expect(staff.rows[0].email_verification_token).toBe(sha256(token));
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

  it("includes a clickable link and an HTML part when PUBLIC_APP_URL is set", async () => {
    const phone = newPhone();
    const email = `html-${phone}@example.com`;
    const previous = process.env.PUBLIC_APP_URL;
    process.env.PUBLIC_APP_URL = "https://app.example.com/";
    sendEmail.mockClear();
    try {
      const res = await signup({ adminPhone: phone, adminEmail: email });
      expect(res.status).toBe(201);
      expect(res.body.verification_required).toBe(true);
      expect(res.body.verification_email_sent).toBe(true);

      const staff = await pool.query(
        "SELECT email_verification_token FROM staff WHERE restaurant_id = $1 AND phone = $2",
        [res.body.restaurant_id, phone]
      );
      const token = tokenFromCall();
      expect(staff.rows[0].email_verification_token).toBe(sha256(token));
      const message = sendEmail.mock.calls[0][1];
      const link = `https://app.example.com/signup.html?verify=${token}`;
      expect(message.subject).toMatch(/Verify/i);
      expect(message.subject).toContain("تأكيد بريدك");
      expect(message.text).toContain(link);
      expect(message.text).toContain(token);
      expect(message.text).toContain("مرحباً");
      expect(message.text).toContain("Hello,");
      expect(message.html).toContain(link);
      expect(message.html).toContain(token);
      expect(message.html).toContain('dir="rtl"');
      expect(message.html).toContain('dir="ltr"');
      expect(message.fromName).toBe("RMan");
      expect(message.replyTo).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.PUBLIC_APP_URL;
      else process.env.PUBLIC_APP_URL = previous;
    }
  });

  it("does not lock the admin when SMTP is not configured", async () => {
    const phone = newPhone();
    const email = `nosmtp-${phone}@example.com`;
    sendEmail.mockClear();
    sendEmail.mockResolvedValueOnce({ ok: false, skipped: true, reason: "smtp not configured" });

    const res = await signup({ adminPhone: phone, adminEmail: email });
    expect(res.status).toBe(201);
    expect(res.body.verification_required).toBe(false);
    expect(res.body.verification_email_sent).toBe(false);
    // A missing SMTP is not retried.
    expect(sendEmail).toHaveBeenCalledTimes(1);

    const staff = await pool.query(
      `SELECT email_verified, email_verification_token, email_verification_expires
         FROM staff WHERE restaurant_id = $1 AND phone = $2`,
      [res.body.restaurant_id, phone]
    );
    expect(staff.rows[0].email_verified).toBe(true);
    expect(staff.rows[0].email_verification_token).toBeNull();
    expect(staff.rows[0].email_verification_expires).toBeNull();

    const login = await request(app)
      .post("/api/auth/login")
      .send({ phone, password: "Password123!" });
    expect(login.status).toBe(200);
  });

  it("retries a temporary send failure once, then keeps verification on", async () => {
    const phone = newPhone();
    const email = `retry-${phone}@example.com`;
    sendEmail.mockClear();
    sendEmail
      .mockRejectedValueOnce(new Error("smtp timeout"))
      .mockResolvedValueOnce({ ok: true });

    const res = await signup({ adminPhone: phone, adminEmail: email });
    expect(res.status).toBe(201);
    expect(res.body.verification_required).toBe(true);
    expect(res.body.verification_email_sent).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(2);

    const blocked = await request(app)
      .post("/api/auth/login")
      .send({ phone, password: "Password123!" });
    expect(blocked.status).toBe(403);
  });

  it("does not lock the admin when the mail send fails", async () => {
    const phone = newPhone();
    const email = `sendfail-${phone}@example.com`;
    sendEmail.mockClear();
    sendEmail
      .mockRejectedValueOnce(new Error("smtp down"))
      .mockRejectedValueOnce(new Error("smtp down"));

    const res = await signup({ adminPhone: phone, adminEmail: email });
    expect(res.status).toBe(201);
    expect(res.body.verification_required).toBe(false);
    expect(sendEmail).toHaveBeenCalledTimes(2);

    const login = await request(app)
      .post("/api/auth/login")
      .send({ phone, password: "Password123!" });
    expect(login.status).toBe(200);
  });
});

describe("resend verification email", () => {
  it("answers the same for an unknown phone and sends nothing", async () => {
    sendEmail.mockClear();
    const res = await request(app)
      .post("/api/tenants/resend-verification")
      .send({ phone: "0500000001" });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("requires a phone", async () => {
    const res = await request(app).post("/api/tenants/resend-verification").send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("skips a fresh token, then issues a new one after the throttle window", async () => {
    const phone = newPhone();
    const email = `resend-${phone}@example.com`;
    sendEmail.mockClear();
    const res = await signup({ adminPhone: phone, adminEmail: email });
    expect(res.status).toBe(201);
    expect(res.body.verification_required).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);

    const first = await pool.query(
      "SELECT id, email_verification_token FROM staff WHERE restaurant_id = $1 AND phone = $2",
      [res.body.restaurant_id, phone]
    );
    const { id, email_verification_token: firstHash } = first.rows[0];
    const firstToken = tokenFromCall(0);
    expect(firstHash).toBe(sha256(firstToken));

    // A token issued a moment ago is not replaced.
    const early = await request(app)
      .post("/api/tenants/resend-verification")
      .send({ phone });
    expect(early.status).toBe(200);
    expect(early.body.ok).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const unchanged = await pool.query(
      "SELECT email_verification_token FROM staff WHERE id = $1",
      [id]
    );
    expect(unchanged.rows[0].email_verification_token).toBe(firstHash);

    // Move the last send time back: the throttle window is over.
    await pool.query(
      "UPDATE staff SET verification_sent_at = now() - interval '2 minutes' WHERE id = $1",
      [id]
    );
    const resent = await request(app)
      .post("/api/tenants/resend-verification")
      .send({ phone });
    expect(resent.status).toBe(200);
    expect(resent.body.ok).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(2);

    const second = await pool.query(
      "SELECT email_verification_token, email_verification_expires FROM staff WHERE id = $1",
      [id]
    );
    const secondHash = second.rows[0].email_verification_token;
    const secondToken = tokenFromCall(1);
    expect(secondHash).toMatch(/^[0-9a-f]{64}$/);
    expect(secondHash).toBe(sha256(secondToken));
    expect(secondHash).not.toBe(firstHash);
    expect(secondToken).not.toBe(firstToken);
    expect(new Date(second.rows[0].email_verification_expires).getTime()).toBeGreaterThan(Date.now());

    const message = sendEmail.mock.calls[1][1];
    expect(message.to).toBe(email);
    expect(message.text).toContain(secondToken);
    expect(message.html).toContain(secondToken);

    // The new token works, the old one does not.
    const old = await request(app).post("/api/tenants/verify-email").send({ token: firstToken });
    expect(old.status).toBe(400);
    const ok = await request(app).post("/api/tenants/verify-email").send({ token: secondToken });
    expect(ok.status).toBe(200);
  });

  it("sends nothing for an account that is already verified", async () => {
    const phone = newPhone();
    sendEmail.mockClear();
    const res = await signup({ adminPhone: phone, adminEmail: `verified-${phone}@example.com` });
    expect(res.status).toBe(201);
    await request(app).post("/api/tenants/verify-email").send({
      token: tokenFromCall(),
    });
    sendEmail.mockClear();
    const resent = await request(app)
      .post("/api/tenants/resend-verification")
      .send({ phone });
    expect(resent.status).toBe(200);
    expect(resent.body.ok).toBe(true);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("stops after the daily resend cap", async () => {
    const previous = process.env.RESEND_VERIFICATION_DAILY_MAX;
    process.env.RESEND_VERIFICATION_DAILY_MAX = "2";
    try {
      const phone = newPhone();
      const email = `daily-${phone}@example.com`;
      sendEmail.mockClear();
      sendEmail.mockResolvedValue({ ok: true });
      const res = await signup({ adminPhone: phone, adminEmail: email });
      expect(res.status).toBe(201);
      const staff = await pool.query(
        "SELECT id FROM staff WHERE restaurant_id = $1 AND phone = $2",
        [res.body.restaurant_id, phone]
      );
      const id = staff.rows[0].id;
      expect(sendEmail).toHaveBeenCalledTimes(1);

      for (let i = 0; i < 2; i += 1) {
        await pool.query(
          "UPDATE staff SET verification_sent_at = now() - interval '2 minutes' WHERE id = $1",
          [id]
        );
        const ok = await request(app).post("/api/tenants/resend-verification").send({ phone });
        expect(ok.status).toBe(200);
        expect(ok.body.ok).toBe(true);
      }
      expect(sendEmail).toHaveBeenCalledTimes(3);

      await pool.query(
        "UPDATE staff SET verification_sent_at = now() - interval '2 minutes' WHERE id = $1",
        [id]
      );
      const capped = await request(app).post("/api/tenants/resend-verification").send({ phone });
      expect(capped.status).toBe(200);
      expect(capped.body.ok).toBe(true);
      expect(sendEmail).toHaveBeenCalledTimes(3);

      const row = await pool.query(
        "SELECT verification_resend_count FROM staff WHERE id = $1",
        [id]
      );
      expect(row.rows[0].verification_resend_count).toBe(2);
    } finally {
      if (previous === undefined) delete process.env.RESEND_VERIFICATION_DAILY_MAX;
      else process.env.RESEND_VERIFICATION_DAILY_MAX = previous;
    }
  });

  it("sends only one mail when two resends arrive at the same moment", async () => {
    const phone = newPhone();
    const email = `race-${phone}@example.com`;
    sendEmail.mockClear();
    sendEmail.mockResolvedValue({ ok: true });
    const res = await signup({ adminPhone: phone, adminEmail: email });
    expect(res.status).toBe(201);
    const staff = await pool.query(
      "SELECT id FROM staff WHERE restaurant_id = $1 AND phone = $2",
      [res.body.restaurant_id, phone]
    );
    await pool.query(
      "UPDATE staff SET verification_sent_at = now() - interval '2 minutes' WHERE id = $1",
      [staff.rows[0].id]
    );
    sendEmail.mockClear();

    const [a, b] = await Promise.all([
      request(app).post("/api/tenants/resend-verification").send({ phone }),
      request(app).post("/api/tenants/resend-verification").send({ phone }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("keeps the old token when the resend fails", async () => {
    const phone = newPhone();
    const email = `resendfail-${phone}@example.com`;
    sendEmail.mockClear();
    const res = await signup({ adminPhone: phone, adminEmail: email });
    expect(res.status).toBe(201);
    const staff = await pool.query(
      "SELECT id, email_verification_token FROM staff WHERE restaurant_id = $1 AND phone = $2",
      [res.body.restaurant_id, phone]
    );
    const { id, email_verification_token: token } = staff.rows[0];
    await pool.query(
      "UPDATE staff SET verification_sent_at = now() - interval '2 minutes' WHERE id = $1",
      [id]
    );
    sendEmail.mockClear();
    sendEmail.mockResolvedValueOnce({ ok: false, skipped: true, reason: "smtp not configured" });

    const resent = await request(app)
      .post("/api/tenants/resend-verification")
      .send({ phone });
    expect(resent.status).toBe(200);
    expect(resent.body.ok).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const after = await pool.query(
      "SELECT email_verification_token FROM staff WHERE id = $1",
      [id]
    );
    expect(after.rows[0].email_verification_token).toBe(token);
  });
});
