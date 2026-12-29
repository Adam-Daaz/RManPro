"use strict";

/**
 * Operators must see when signup verification mail is skipped or fails:
 * /health reports whether the platform SMTP is set, and a failed send raises
 * one ops alert per cooldown window.
 */

const request = require("supertest");

jest.mock("../src/services/email", () => {
  const actual = jest.requireActual("../src/services/email");
  return { ...actual, sendEmail: jest.fn().mockResolvedValue({ ok: true }) };
});

const app = require("../src/app");
const { sendEmail, platformSmtpConfig, buildMime } = require("../src/services/email");
const { notifyVerificationMailFailure } = require("../src/services/metrics-alerts");
const { adminPool } = require("./helpers/db");

const SMTP_KEYS = [
  "PLATFORM_OPS_SMTP_HOST",
  "PLATFORM_OPS_SMTP_PORT",
  "PLATFORM_OPS_SMTP_SECURE",
  "PLATFORM_OPS_SMTP_USER",
  "PLATFORM_OPS_SMTP_PASSWORD",
  "PLATFORM_OPS_SMTP_FROM",
  "SMTP_HOST",
  "SMTP_PORT",
  "PLATFORM_OPS_ALERT_EMAIL",
];

let savedEnv;
const saved = {};

beforeAll(() => {
  savedEnv = {};
  for (const key of SMTP_KEYS) savedEnv[key] = process.env[key];
});

function clearSmtpEnv() {
  for (const key of SMTP_KEYS) delete process.env[key];
}

function restoreSmtpEnv() {
  for (const key of SMTP_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
}

afterEach(() => {
  restoreSmtpEnv();
});

afterAll(async () => {
  for (const id of Object.values(saved)) {
    await adminPool.query("DELETE FROM alert_log WHERE restaurant_id = $1 AND kind = $2", [
      id.restaurantId,
      "verification_mail_failed",
    ]).catch(() => {});
  }
  await adminPool.end();
});

describe("mail headers", () => {
  it("adds a sender display name and a Reply-To when given", () => {
    const mime = buildMime({
      from: "noreply@rman.test",
      fromName: "RMan",
      to: "owner@example.com",
      subject: "Verify",
      text: "body",
      replyTo: "support@rman.test",
    });
    expect(mime).toContain('From: "RMan" <noreply@rman.test>');
    expect(mime).toContain("Reply-To: support@rman.test");

    const plainFrom = buildMime({
      from: "\" Cafe \" <noreply@rman.test>",
      fromName: "RMan",
      to: "owner@example.com",
      subject: "Verify",
      text: "body",
    });
    expect(plainFrom).toContain('From: " Cafe " <noreply@rman.test>');
    expect(plainFrom).not.toContain("Reply-To:");
  });

  it("does not allow a line break in the sender name or Reply-To", () => {
    const mime = buildMime({
      from: "noreply@rman.test",
      fromName: "RMan\r\nBcc: evil@example.com",
      to: "owner@example.com",
      subject: "Verify",
      text: "body",
      replyTo: "support@rman.test\r\nBcc: evil@example.com",
    });
    expect(mime).not.toContain("\r\nBcc:");
  });
});

describe("platform SMTP visibility", () => {
  it("reports in /health whether verification mail can be sent", async () => {
    clearSmtpEnv();
    const off = await request(app).get("/health");
    expect(off.status).toBe(200);
    expect(off.body.smtp).toEqual({ verification_ready: false });

    process.env.PLATFORM_OPS_SMTP_HOST = "smtp.example.com";
    const on = await request(app).get("/health");
    expect(on.body.smtp).toEqual({ verification_ready: true });
  });

  it("prefers the platform ops SMTP names over the generic SMTP names", () => {
    clearSmtpEnv();
    process.env.SMTP_HOST = "generic.example.com";
    process.env.SMTP_PORT = "2525";
    expect(platformSmtpConfig()).toMatchObject({
      host: "generic.example.com",
      port: 2525,
      secure: false,
    });

    process.env.PLATFORM_OPS_SMTP_HOST = "ops.example.com";
    process.env.PLATFORM_OPS_SMTP_SECURE = "true";
    expect(platformSmtpConfig()).toMatchObject({
      host: "ops.example.com",
      port: 465,
      secure: true,
    });
  });
});

describe("verification mail failure alert", () => {
  it("sends one ops mail per cooldown window", async () => {
    const found = await adminPool.query("SELECT id FROM restaurants ORDER BY id LIMIT 1");
    const restaurantId = found.rows[0].id;
    saved.restaurantId = restaurantId;
    await adminPool.query("DELETE FROM alert_log WHERE restaurant_id = $1 AND kind = $2", [
      restaurantId,
      "verification_mail_failed",
    ]);

    clearSmtpEnv();
    process.env.PLATFORM_OPS_SMTP_HOST = "smtp.example.com";
    process.env.PLATFORM_OPS_ALERT_EMAIL = "ops@example.com";
    sendEmail.mockClear();

    const first = await notifyVerificationMailFailure({
      restaurantId,
      staffId: null,
      reason: "smtp not configured",
    });
    expect(first).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][1].to).toBe("ops@example.com");
    expect(sendEmail.mock.calls[0][1].text).toContain("smtp not configured");

    const second = await notifyVerificationMailFailure({
      restaurantId,
      staffId: null,
      reason: "smtp not configured",
    });
    expect(second).toBe(false);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("does nothing when no ops alert address is set", async () => {
    clearSmtpEnv();
    sendEmail.mockClear();
    const result = await notifyVerificationMailFailure({
      restaurantId: "00000000-0000-0000-0000-000000000000",
      reason: "smtp down",
    });
    expect(result).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
