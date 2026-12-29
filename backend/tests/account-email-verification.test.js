"use strict";

/**
 * Account email management: a signed-in admin can change the email (with the
 * current password) and request a new verification link. A platform-created
 * admin with an email also gets a verification mail. The no-lockout rule holds
 * in every path: if the mail is skipped or fails, the account stays usable.
 */

const crypto = require("node:crypto");
const request = require("supertest");

jest.mock("../src/services/email", () => ({
  sendEmail: jest.fn().mockResolvedValue({ ok: true }),
  platformSmtpConfig: jest.fn(() => ({ host: "smtp.test" })),
}));

const app = require("../src/app");
const { sendEmail } = require("../src/services/email");
const { adminPool } = require("./helpers/db");
const {
  createOperatorToken,
  deletePlatformOperator,
  provisionTenant,
} = require("./helpers/platform-operator");

const pool = adminPool;
const createdRestaurants = [];
let phoneSeq = 0;
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function newPhone() {
  phoneSeq += 1;
  return "05" + String(Date.now()).slice(-6) + String(phoneSeq).padStart(2, "0");
}

function tokenFromCall(index = -1) {
  const calls = sendEmail.mock.calls;
  const message = calls[index < 0 ? calls.length + index : index][1];
  const match = /Code: ([0-9a-f]{64})/.exec(message.text);
  if (!match) throw new Error("no verification code in the mail");
  return match[1];
}

async function signup(body) {
  const res = await request(app).post("/api/tenants/signup").send({
    name: "Account Mail Cafe",
    adminName: "Account Admin",
    adminPassword: "Password123!",
    ...body,
  });
  if (res.body && res.body.restaurant_id) createdRestaurants.push(res.body.restaurant_id);
  return res;
}

async function login(phone, password = "Password123!") {
  return request(app).post("/api/auth/login").send({ phone, password });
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

describe("admin changes the account email", () => {
  it("stores the email in lowercase and refuses a duplicate across tenants", async () => {
    const phoneA = newPhone();
    const mixedEmail = `Mixed-${phoneA}@Example.COM`;
    const first = await signup({ adminPhone: phoneA, adminEmail: mixedEmail });
    expect(first.status).toBe(201);
    const row = await pool.query(
      "SELECT email FROM staff WHERE restaurant_id = $1 AND phone = $2",
      [first.body.restaurant_id, phoneA]
    );
    expect(row.rows[0].email).toBe(mixedEmail.toLowerCase());

    const second = await signup({
      adminPhone: newPhone(),
      adminEmail: mixedEmail.toLowerCase(),
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("email_in_use");
  });

  it("refuses to change to an email that another admin already uses", async () => {
    const phoneA = newPhone();
    const takenEmail = `taken-${phoneA}@example.com`;
    await signup({ adminPhone: phoneA, adminEmail: takenEmail });

    const phoneB = newPhone();
    await signup({ adminPhone: phoneB });
    const signedIn = await login(phoneB);
    const res = await request(app)
      .patch("/api/auth/email")
      .set({ Authorization: `Bearer ${signedIn.body.access_token}` })
      .send({ email: takenEmail.toUpperCase(), password: "Password123!" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("email_in_use");
  });

  it("saves a new email, re-verifies it, and blocks login until confirmed", async () => {
    const phone = newPhone();
    const firstEmail = `first-${phone}@example.com`;
    const created = await signup({ adminPhone: phone, adminEmail: firstEmail });
    expect(created.status).toBe(201);
    const verifyFirst = await request(app)
      .post("/api/tenants/verify-email")
      .send({ token: tokenFromCall() });
    expect(verifyFirst.status).toBe(200);

    const signedIn = await login(phone);
    expect(signedIn.status).toBe(200);
    const auth = { Authorization: `Bearer ${signedIn.body.access_token}` };

    // The wrong password does not change the email.
    const wrong = await request(app)
      .patch("/api/auth/email")
      .set(auth)
      .send({ email: "wrong@example.com", password: "not-the-password" });
    expect(wrong.status).toBe(401);
    const stillFirst = await pool.query(
      "SELECT email FROM staff WHERE restaurant_id = $1 AND phone = $2",
      [created.body.restaurant_id, phone]
    );
    expect(stillFirst.rows[0].email).toBe(firstEmail);

    const secondEmail = `second-${phone}@example.com`;
    sendEmail.mockClear();
    const changed = await request(app)
      .patch("/api/auth/email")
      .set(auth)
      .send({ email: secondEmail, password: "Password123!" });
    expect(changed.status).toBe(200);
    expect(changed.body.email).toBe(secondEmail);
    expect(changed.body.verification_required).toBe(true);
    expect(changed.body.verification_email_sent).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);

    const secondToken = tokenFromCall();
    const row = await pool.query(
      "SELECT email, email_verified, email_verification_token FROM staff WHERE restaurant_id = $1 AND phone = $2",
      [created.body.restaurant_id, phone]
    );
    expect(row.rows[0].email).toBe(secondEmail);
    expect(row.rows[0].email_verified).toBe(false);
    expect(row.rows[0].email_verification_token).toBe(sha256(secondToken));

    const blocked = await login(phone);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("email_verification_required");

    const verified = await request(app)
      .post("/api/tenants/verify-email")
      .send({ token: secondToken });
    expect(verified.status).toBe(200);
    expect((await login(phone)).status).toBe(200);
  });

  it("saves the email and keeps the account usable when the mail is skipped", async () => {
    const phone = newPhone();
    const created = await signup({ adminPhone: phone });
    expect(created.status).toBe(201);
    const signedIn = await login(phone);
    expect(signedIn.status).toBe(200);
    const auth = { Authorization: `Bearer ${signedIn.body.access_token}` };

    sendEmail.mockClear();
    sendEmail.mockResolvedValueOnce({ ok: false, skipped: true, reason: "smtp not configured" });
    const email = `saved-${phone}@example.com`;
    const changed = await request(app)
      .patch("/api/auth/email")
      .set(auth)
      .send({ email, password: "Password123!" });
    expect(changed.status).toBe(200);
    expect(changed.body.email).toBe(email);
    expect(changed.body.verification_required).toBe(false);
    expect(changed.body.verification_email_sent).toBe(false);

    const row = await pool.query(
      "SELECT email, email_verified, email_verification_token FROM staff WHERE restaurant_id = $1 AND phone = $2",
      [created.body.restaurant_id, phone]
    );
    expect(row.rows[0].email).toBe(email);
    expect(row.rows[0].email_verified).toBe(true);
    expect(row.rows[0].email_verification_token).toBeNull();
    expect((await login(phone)).status).toBe(200);
  });

  it("rejects a malformed email and a non-admin caller", async () => {
    const phone = newPhone();
    await signup({ adminPhone: phone });
    const signedIn = await login(phone);
    const auth = { Authorization: `Bearer ${signedIn.body.access_token}` };

    const bad = await request(app)
      .patch("/api/auth/email")
      .set(auth)
      .send({ email: "not-an-email", password: "Password123!" });
    expect(bad.status).toBe(400);

    const cashier = await login("0502222222", "Admin@1234");
    expect(cashier.status).toBe(200);
    const notAdmin = await request(app)
      .patch("/api/auth/email")
      .set({ Authorization: `Bearer ${cashier.body.access_token}` })
      .send({ email: "cashier@example.com", password: "Admin@1234" });
    expect(notAdmin.status).toBe(403);
  });

  it("sends a fresh verification link for the saved email on request", async () => {
    const phone = newPhone();
    const email = `resend-me-${phone}@example.com`;
    const created = await signup({ adminPhone: phone, adminEmail: email });
    const signedIn = await login(phone);
    expect(signedIn.status).toBe(403);

    // Verify first so login works, then ask for another verification link.
    await request(app).post("/api/tenants/verify-email").send({ token: tokenFromCall() });
    const ok = await login(phone);
    const auth = { Authorization: `Bearer ${ok.body.access_token}` };
    sendEmail.mockClear();

    const sent = await request(app).post("/api/auth/verify-email/send").set(auth).send({});
    expect(sent.status).toBe(200);
    expect(sent.body.ok).toBe(true);
    expect(sent.body.verification_required).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][1].to).toBe(email);

    const row = await pool.query(
      "SELECT email_verified, email_verification_token FROM staff WHERE restaurant_id = $1 AND phone = $2",
      [created.body.restaurant_id, phone]
    );
    // Already verified: sending a mail keeps the account usable.
    expect(row.rows[0].email_verified).toBe(true);
    expect(row.rows[0].email_verification_token).toBe(sha256(tokenFromCall()));
    expect((await login(phone)).status).toBe(200);

    // A failed send also keeps the verified admin able to sign in.
    sendEmail.mockClear();
    sendEmail.mockResolvedValueOnce({ ok: false, skipped: true, reason: "smtp not configured" });
    const failed = await request(app).post("/api/auth/verify-email/send").set(auth).send({});
    expect(failed.status).toBe(200);
    expect(failed.body.verification_email_sent).toBe(false);
    const afterFail = await pool.query(
      "SELECT email_verified, email_verification_token FROM staff WHERE restaurant_id = $1 AND phone = $2",
      [created.body.restaurant_id, phone]
    );
    expect(afterFail.rows[0].email_verified).toBe(true);
    expect(afterFail.rows[0].email_verification_token).toBeNull();
    expect((await login(phone)).status).toBe(200);

    // No saved email: nothing to send.
    const noEmailPhone = newPhone();
    await signup({ adminPhone: noEmailPhone });
    const noEmailLogin = await login(noEmailPhone);
    const noEmail = await request(app)
      .post("/api/auth/verify-email/send")
      .set({ Authorization: `Bearer ${noEmailLogin.body.access_token}` })
      .send({});
    expect(noEmail.status).toBe(400);
  });
});

describe("platform operator provisions an admin with an email", () => {
  let operator;
  let operatorToken;

  beforeAll(async () => {
    const created = await createOperatorToken(app, {
      phone: "0500000079",
      name: "Email Provision Operator",
    });
    operator = created.operator;
    operatorToken = created.token;
  });

  afterAll(async () => {
    await deletePlatformOperator(operator && operator.id);
  });

  it("mails a verification link and blocks login until the admin confirms", async () => {
    const phone = newPhone();
    const email = `provisioned-${phone}@example.com`;
    sendEmail.mockClear();
    const res = await provisionTenant(app, operatorToken, {
      name: "Provisioned Email Cafe",
      adminName: "Provisioned Admin",
      adminPhone: phone,
      adminPassword: "Password123!",
      adminEmail: email,
    });
    expect(res.status).toBe(201);
    createdRestaurants.push(res.body.restaurant_id);
    expect(res.body.verification_required).toBe(true);
    expect(res.body.verification_email_sent).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][1].to).toBe(email);

    expect((await login(phone)).status).toBe(403);
    const token = tokenFromCall();
    const verified = await request(app).post("/api/tenants/verify-email").send({ token });
    expect(verified.status).toBe(200);
    expect((await login(phone)).status).toBe(200);
  });

  it("unlocks the provisioned admin when the mail fails", async () => {
    const phone = newPhone();
    sendEmail.mockClear();
    sendEmail.mockResolvedValueOnce({ ok: false, skipped: true, reason: "smtp not configured" });
    const res = await provisionTenant(app, operatorToken, {
      name: "Provisioned No SMTP Cafe",
      adminName: "Provisioned Admin",
      adminPhone: phone,
      adminPassword: "Password123!",
      adminEmail: `provisioned-fail-${phone}@example.com`,
    });
    expect(res.status).toBe(201);
    createdRestaurants.push(res.body.restaurant_id);
    expect(res.body.verification_required).toBe(false);
    expect(res.body.verification_email_sent).toBe(false);
    expect((await login(phone)).status).toBe(200);
  });

  it("rejects a malformed email before creating the tenant", async () => {
    const res = await provisionTenant(app, operatorToken, {
      name: "Bad Email Cafe",
      adminName: "Bad Email Admin",
      adminPhone: newPhone(),
      adminPassword: "Password123!",
      adminEmail: "bad-email",
    });
    expect(res.status).toBe(400);
  });
});
