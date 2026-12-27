"use strict";

/**
 * Follow-ups on top of shifts and alerts:
 *   * a cash difference cannot be closed without a note;
 *   * an old kitchen order emails the owner once;
 *   * the daily summary goes out once on the chosen hour;
 *   * an invoice can be emailed to a customer.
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
const { riyadhDay } = require("./helpers/riyadh-day");
const { sendEmail } = require("../src/services/email");
const {
  notifyOverdueOrders,
  sendDailySummaries,
  notifyShiftClosed,
} = require("../src/services/ops-mail");
const { emailInvoice } = require("../src/services/invoice-mail");

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";

let adminToken;
let staffId;
let originalSettings;
const createdOrderIds = [];
const createdShiftIds = [];

const auth = () => ({ Authorization: `Bearer ${adminToken}` });

async function setAlerts(alerts) {
  const current = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [RESTAURANT]);
  const settings = current.rows[0].settings || {};
  settings.alerts = { email: "owner@example.com", enabled: true, ...alerts };
  settings.smtp = { ...(settings.smtp || {}), host: "smtp.example.com", port: 587 };
  await pool.query("UPDATE restaurants SET settings = $1::jsonb WHERE id = $2", [
    JSON.stringify(settings),
    RESTAURANT,
  ]);
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  expect(login.status).toBe(200);
  adminToken = login.body.access_token;

  const current = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [RESTAURANT]);
  originalSettings = current.rows[0].settings || {};

  // A staff member with no open shift, so the close tests do not collide.
  const staff = await pool.query(
    `SELECT id FROM staff
      WHERE restaurant_id = $1 AND is_active = TRUE
        AND id NOT IN (SELECT staff_id FROM shifts WHERE status = 'open')
      LIMIT 1`,
    [RESTAURANT]
  );
  staffId = staff.rows[0].id;
});

afterAll(async () => {
  for (const id of createdOrderIds) {
    await pool.query("DELETE FROM order_items WHERE order_id = $1", [id]);
    await pool.query("DELETE FROM orders WHERE id = $1", [id]);
  }
  for (const id of createdShiftIds) {
    await pool.query("DELETE FROM shifts WHERE id = $1", [id]);
  }
  await pool.query("UPDATE restaurants SET settings = $1::jsonb WHERE id = $2", [
    JSON.stringify(originalSettings),
    RESTAURANT,
  ]);
  await pool.end();
});

beforeEach(async () => {
  sendEmail.mockReset();
  sendEmail.mockResolvedValue({ ok: true });
  await pool.query("DELETE FROM ops_mail_log WHERE restaurant_id = $1 AND kind = 'daily_summary'", [
    RESTAURANT,
  ]);
});

describe("closing a shift with a difference", () => {
  it("refuses to close without a note, then stores the note", async () => {
    const shift = await pool.query(
      `INSERT INTO shifts (restaurant_id, staff_id, opened_at, opening_cash, status)
       VALUES ($1, $2, now() - interval '1 hour', 100, 'open') RETURNING id`,
      [RESTAURANT, staffId]
    );
    const shiftId = shift.rows[0].id;
    createdShiftIds.push(shiftId);

    const refused = await request(app)
      .post(`/api/shifts/${shiftId}/close`)
      .set(auth())
      .send({ counted_cash: 90 });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe("difference_note_required");

    const closed = await request(app)
      .post(`/api/shifts/${shiftId}/close`)
      .set(auth())
      .send({ counted_cash: 90, difference_note: "نقص عند العد" });
    expect(closed.status).toBe(200);
    expect(Number(closed.body.shift.difference)).toBe(-10);
    expect(closed.body.shift.difference_note).toBe("نقص عند العد");
  });
});

describe("shift close email", () => {
  it("mails the closing figures to the owner", async () => {
    await setAlerts({ shift_summary: true });
    const shift = await pool.query(
      `INSERT INTO shifts (restaurant_id, staff_id, opened_at, opening_cash, expected_cash,
                           counted_cash, difference_note, status, closed_at)
       VALUES ($1, $2, now() - interval '3 hours', 100, 140, 130,
               'نقص عند العد', 'closed', now())
       RETURNING id, staff_id, opening_cash, expected_cash, counted_cash, difference, difference_note, closed_at`,
      [RESTAURANT, staffId]
    );
    createdShiftIds.push(shift.rows[0].id);

    const ok = await notifyShiftClosed(RESTAURANT, shift.rows[0]);
    expect(ok).toBe(true);
    const message = sendEmail.mock.calls[0][1];
    expect(message.to).toBe("owner@example.com");
    expect(message.subject).toContain("-10.00");
    expect(message.text).toContain("نقص عند العد");
    expect(message.text).toContain("140.00");
  });

  it("stays quiet when the owner turned it off", async () => {
    await setAlerts({ shift_summary: false });
    const ok = await notifyShiftClosed(RESTAURANT, {
      id: "00000000-0000-0000-0000-000000000009",
      staff_id: staffId,
      opening_cash: 0,
      expected_cash: 0,
      counted_cash: 0,
      difference: 0,
    });
    expect(ok).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("overdue kitchen orders", () => {
  it("emails the owner once and marks the order", async () => {
    await setAlerts({ overdue: true, overdue_minutes: 15 });
    const order = await pool.query(
      `INSERT INTO orders (restaurant_id, order_type, status, payment_status, created_by,
                           subtotal, tax_mode, tax_rate, tax_amount, grand_total, created_at)
       VALUES ($1, 'dine_in', 'preparing', 'unpaid', $2, 0, 'inclusive', 0.15, 0, 0,
               now() - interval '90 minutes')
       RETURNING id`,
      [RESTAURANT, staffId]
    );
    const orderId = order.rows[0].id;
    createdOrderIds.push(orderId);

    const sent = await notifyOverdueOrders();
    expect(sent).toBeGreaterThanOrEqual(1);
    expect(sendEmail).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ to: "owner@example.com" })
    );

    const marked = await pool.query("SELECT overdue_notified_at FROM orders WHERE id = $1", [orderId]);
    expect(marked.rows[0].overdue_notified_at).toBeTruthy();

    sendEmail.mockClear();
    await notifyOverdueOrders();
    const repeated = sendEmail.mock.calls.some((call) =>
      String(call[1].text || "").includes(String(orderId).slice(0, 8))
    );
    expect(repeated).toBe(false);
  });

  it("uses a unit's own warning time when it comes before the restaurant limit", async () => {
    await setAlerts({ overdue: true, overdue_minutes: 60 });
    const unit = await pool.query(
      "SELECT id, name FROM production_units WHERE restaurant_id = $1 AND is_default LIMIT 1",
      [RESTAURANT]
    );
    const kitchen = unit.rows[0];
    const item = await pool.query(
      "SELECT id, name, price FROM menu_items WHERE restaurant_id = $1 ORDER BY sort_order LIMIT 1",
      [RESTAURANT]
    );
    const menuItem = item.rows[0];
    try {
      const order = await pool.query(
        `INSERT INTO orders (restaurant_id, order_type, status, payment_status, created_by,
                             subtotal, tax_mode, tax_rate, tax_amount, grand_total, created_at)
         VALUES ($1, 'dine_in', 'preparing', 'unpaid', $2, 0, 'inclusive', 0.15, 0, 0,
                 now() - interval '12 minutes')
         RETURNING id`,
        [RESTAURANT, staffId]
      );
      const orderId = order.rows[0].id;
      createdOrderIds.push(orderId);
      await pool.query(
        `INSERT INTO order_items (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty, line_total)
         VALUES ($1, $2, $3, $4, $5, 1, $5)`,
        [RESTAURANT, orderId, menuItem.id, menuItem.name, menuItem.price]
      );
      const assigned = await pool.query("SELECT production_unit_id FROM order_items WHERE order_id = $1", [orderId]);
      expect(assigned.rows[0].production_unit_id).toBe(kitchen.id);

      // 12 minutes is inside the restaurant's 60-minute limit.
      await notifyOverdueOrders();
      const early = sendEmail.mock.calls.some((call) => String(call[1].text || "").includes(String(orderId).slice(0, 8)));
      expect(early).toBe(false);

      // The unit's own 5-minute limit is the earlier one, so the mail goes out.
      await pool.query("UPDATE production_units SET warning_minutes = 5 WHERE id = $1", [kitchen.id]);
      const sent = await notifyOverdueOrders();
      expect(sent).toBeGreaterThanOrEqual(1);
      const message = sendEmail.mock.calls.find((call) => String(call[1].text || "").includes(String(orderId).slice(0, 8)));
      expect(message).toBeTruthy();
      expect(message[1].text).toContain(kitchen.name);
    } finally {
      await pool.query("UPDATE production_units SET warning_minutes = NULL WHERE id = $1", [kitchen.id]);
    }
  });

  it("stays quiet when the owner turned overdue alerts off", async () => {
    await setAlerts({ overdue: false });
    const order = await pool.query(
      `INSERT INTO orders (restaurant_id, order_type, status, payment_status, created_by,
                           subtotal, tax_mode, tax_rate, tax_amount, grand_total, created_at)
       VALUES ($1, 'takeaway', 'pending', 'unpaid', $2, 0, 'inclusive', 0.15, 0, 0,
               now() - interval '2 hours')
       RETURNING id`,
      [RESTAURANT, staffId]
    );
    createdOrderIds.push(order.rows[0].id);
    await notifyOverdueOrders();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("daily summary", () => {
  it("sends once on the chosen hour", async () => {
    await setAlerts({ daily_summary: true, summary_hour: 10 });
    const at = new Date();
    at.setHours(10, 15, 0, 0);

    await sendDailySummaries(at);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][1].text).toContain("ملخص اليوم");
    // The owner needs the direction, not one flat number.
    expect(sendEmail.mock.calls[0][1].text).toContain("مقارنة آخر 7 أيام");

    await sendDailySummaries(at);
    expect(sendEmail).toHaveBeenCalledTimes(1);

    const logged = await pool.query(
      "SELECT day FROM ops_mail_log WHERE restaurant_id = $1 AND kind = 'daily_summary'",
      [RESTAURANT]
    );
    expect(logged.rowCount).toBe(1);
    expect(riyadhDay(new Date(logged.rows[0].day))).toBe(riyadhDay(at));
  });

  it("leaves the day open when the send fails, so a retry is allowed", async () => {
    await setAlerts({ daily_summary: true, summary_hour: 10 });
    const at = new Date();
    at.setHours(10, 5, 0, 0);

    sendEmail.mockResolvedValueOnce({ ok: false });
    await sendDailySummaries(at);
    const afterFail = await pool.query(
      "SELECT 1 FROM ops_mail_log WHERE restaurant_id = $1 AND kind = 'daily_summary'",
      [RESTAURANT]
    );
    expect(afterFail.rowCount).toBe(0);

    await sendDailySummaries(at);
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it("does not send at another hour", async () => {
    await setAlerts({ daily_summary: true, summary_hour: 10 });
    const at = new Date();
    at.setHours(11, 0, 0, 0);
    await sendDailySummaries(at);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("invoice by email", () => {
  it("sends the invoice figures and the print link", async () => {
    const order = await pool.query(
      `INSERT INTO orders (restaurant_id, order_type, status, payment_status, created_by,
                           subtotal, tax_mode, tax_rate, tax_amount, grand_total,
                           invoice_number, issued_at)
       VALUES ($1, 'takeaway', 'paid', 'paid', $2, 10, 'inclusive', 0.15, 1.5, 11.5,
               'INV-EMAIL-1', now())
       RETURNING id`,
      [RESTAURANT, staffId]
    );
    createdOrderIds.push(order.rows[0].id);
    await setAlerts({});

    const result = await emailInvoice(
      RESTAURANT,
      order.rows[0].id,
      "guest@example.com",
      "http://localhost:3000"
    );
    expect(result.ok).toBe(true);
    const message = sendEmail.mock.calls[0][1];
    expect(message.to).toBe("guest@example.com");
    expect(message.text).toContain("INV-EMAIL-1");
    expect(message.text).toContain("http://localhost:3000/print-a4.html?order=");
  });

  it("rejects an address that is not an email", async () => {
    const res = await request(app)
      .post(`/api/orders/${createdOrderIds[0]}/invoice/email`)
      .set(auth())
      .send({ to: "not-an-email" });
    expect(res.status).toBe(400);
  });
});
