"use strict";

/**
 * Owner alerts: the address is saved, the test button really calls the mailer,
 * and a low-stock email is sent once per item, not on every sale.
 */

const request = require("supertest");

jest.mock("../src/services/email", () => ({
  sendEmail: jest.fn(),
  getSmtpConfig: jest.fn(),
  buildMime: jest.fn(),
}));

const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const { sendEmail } = require("../src/services/email");
const { notifyLowStock, resetThrottle } = require("../src/services/alerts");

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";

let adminToken;
let originalSettings;

const auth = () => ({ Authorization: `Bearer ${adminToken}` });

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  expect(login.status).toBe(200);
  adminToken = login.body.access_token;

  const current = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [RESTAURANT]);
  originalSettings = current.rows[0].settings || {};
});

afterAll(async () => {
  await pool.query("UPDATE restaurants SET settings = $1::jsonb WHERE id = $2", [
    JSON.stringify(originalSettings),
    RESTAURANT,
  ]);
  await pool.end();
});

beforeEach(() => {
  sendEmail.mockReset();
  sendEmail.mockResolvedValue({ ok: true });
  resetThrottle();
});

describe("owner alert settings", () => {
  it("saves and returns the alert address", async () => {
    const saved = await request(app)
      .patch("/api/settings/alerts")
      .set(auth())
      .send({
        email: "owner@example.com",
        enabled: true,
        low_stock: true,
        overdue: true,
        service_request: true,
        cash_short: true,
        margin: true,
        cooldown_minutes: 60,
        service_request_minutes: 10,
      });
    expect(saved.status).toBe(200);
    expect(saved.body.alerts.email).toBe("owner@example.com");

    const read = await request(app).get("/api/settings/alerts").set(auth());
    expect(read.status).toBe(200);
    expect(read.body.alerts).toEqual({
      email: "owner@example.com",
      enabled: true,
      low_stock: true,
      overdue: true,
      overdue_minutes: 20,
      shift_summary: true,
      daily_summary: false,
      summary_hour: 22,
      cooldown_minutes: 60,
      service_request: true,
      service_request_minutes: 10,
      cash_short: true,
      cash_short_amount: 0,
      cash_short_pct: 0,
      margin: true,
      telegram_chat_id: "",
      telegram_bot_token: "",
    });
  });

  it("rejects an address that is not an email", async () => {
    const res = await request(app)
      .patch("/api/settings/alerts")
      .set(auth())
      .send({ email: "not-an-address" });
    expect(res.status).toBe(400);
  });

  it("sends a test email to the saved address", async () => {
    await request(app)
      .patch("/api/settings/alerts")
      .set(auth())
      .send({ email: "owner@example.com" });

    const res = await request(app).post("/api/settings/alerts/test").set(auth());
    expect(res.status).toBe(200);
    expect(sendEmail).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ to: "owner@example.com" })
    );
  });
});

describe("low-stock notification", () => {
  async function configureAlerts() {
    await request(app)
      .patch("/api/settings/alerts")
      .set(auth())
      .send({ email: "owner@example.com", enabled: true, low_stock: true });
    // notifyLowStock also needs a mail server; the SMTP host is enough here.
    const current = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [RESTAURANT]);
    const settings = current.rows[0].settings || {};
    settings.smtp = { ...(settings.smtp || {}), host: "smtp.example.com", port: 587 };
    await pool.query("UPDATE restaurants SET settings = $1::jsonb WHERE id = $2", [
      JSON.stringify(settings),
      RESTAURANT,
    ]);
  }

  it("emails the owner and lists the item", async () => {
    await configureAlerts();
    const result = await notifyLowStock(RESTAURANT, [
      { id: "item-1", name: "طحينة", unit: "kg", current_stock: 1.5, minimum_stock: 2 },
    ]);
    expect(result.sent).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const message = sendEmail.mock.calls[0][1];
    expect(message.to).toBe("owner@example.com");
    expect(message.text).toContain("طحينة");
  });

  it("does not repeat the email for the same item right away", async () => {
    await configureAlerts();
    const item = { id: "item-2", name: "بقدونس", unit: "kg", current_stock: 1, minimum_stock: 2 };
    await notifyLowStock(RESTAURANT, [item]);
    const second = await notifyLowStock(RESTAURANT, [item]);
    expect(second.sent).toBe(false);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when the low-stock switch is off", async () => {
    await configureAlerts();
    await request(app)
      .patch("/api/settings/alerts")
      .set(auth())
      .send({ email: "owner@example.com", enabled: true, low_stock: false });

    const result = await notifyLowStock(RESTAURANT, [
      { id: "item-4", name: "خيار", unit: "kg", current_stock: 1, minimum_stock: 3 },
    ]);
    expect(result.sent).toBe(false);
    expect(result.reason).toBe("low-stock alerts are off");
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("stays quiet when no address is set", async () => {
    await request(app).patch("/api/settings/alerts").set(auth()).send({ email: "" });
    const result = await notifyLowStock(RESTAURANT, [
      { id: "item-3", name: "أرز", unit: "kg", current_stock: 1, minimum_stock: 5 },
    ]);
    expect(result.sent).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
