"use strict";

/**
 * Atlas phase 7 — manager alerts.
 *
 * One sweep turns a cash difference at a shift close and an open table call
 * into one email per kind, writes the cooldown rows in `alert_log`, and does
 * not send the same alert again inside the cooldown.
 *
 * SMTP is a tiny local server inside the test, so nothing leaves the machine.
 */

const net = require("node:net");
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const { runAlertSweep } = require("../src/services/manager-alerts");

let managerToken;
let restaurantId;
let staffId;
let tableId;
let shiftId;
let serviceRequestId;
let smtpServer;
let smtpPort;
let mails = 0;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

// Accept every command and count one message per DATA block.
function startSmtp() {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      let inData = false;
      socket.write("220 test smtp\r\n");
      socket.on("data", (chunk) => {
        const text = chunk.toString("utf8");
        if (inData) {
          if (text.includes("\r\n.\r\n")) {
            inData = false;
            mails += 1;
            socket.write("250 queued\r\n");
          }
          return;
        }
        const cmd = text.trim().toUpperCase();
        if (cmd.startsWith("EHLO") || cmd.startsWith("HELO")) socket.write("250 ok\r\n");
        else if (cmd.startsWith("DATA")) {
          inData = true;
          socket.write("354 go\r\n");
        } else if (cmd.startsWith("QUIT")) {
          socket.write("221 bye\r\n");
          socket.end();
        } else socket.write("250 ok\r\n");
      });
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  managerToken = await login("0502222222", "Admin@1234");

  smtpServer = await startSmtp();
  smtpPort = smtpServer.address().port;

  // A restaurant of its own: the sweep must not depend on, or disturb, the
  // demo restaurant the other tests share.
  const ownRestaurant = await pool.query(
    `INSERT INTO restaurants (name, settings) VALUES ($1, '{}'::jsonb) RETURNING id`,
    [`تنبيهات ${String(Date.now()).slice(-6)}`]
  );
  restaurantId = ownRestaurant.rows[0].id;
  const suffix = String(Date.now()).slice(-6);
  const ownStaff = await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, pin_hash)
     VALUES ($1, 'مدير التنبيهات', $2, 'manager', 'x') RETURNING id`,
    [restaurantId, `057${suffix}`]
  );
  staffId = ownStaff.rows[0].id;

  const settings = {};
  settings.alerts = {
    ...(settings.alerts || {}),
    email: "owner@example.test",
    enabled: true,
    low_stock: false,
    overdue: false,
    service_request: true,
    service_request_minutes: 10,
    cash_short: true,
    margin: false,
    cooldown_minutes: 60,
  };
  settings.smtp = { ...(settings.smtp || {}), host: "127.0.0.1", port: smtpPort, enabled: true };
  await pool.query("UPDATE restaurants SET settings = $2::jsonb WHERE id = $1", [
    restaurantId,
    JSON.stringify(settings),
  ]);

  const shift = await pool.query(
    `INSERT INTO shifts
       (restaurant_id, staff_id, opened_at, closed_at, opening_cash, expected_cash, counted_cash, status)
     VALUES ($1, $2, now() - interval '4 hours', now(), 0, 100, 90, 'closed')
     RETURNING id`,
    [restaurantId, staffId]
  );
  shiftId = shift.rows[0].id;

  const next = await pool.query(
    "SELECT COALESCE(MAX(table_number), 0) + 1 AS number FROM tables WHERE restaurant_id = $1",
    [restaurantId]
  );
  const table = await pool.query(
    `INSERT INTO tables (restaurant_id, table_number, capacity) VALUES ($1, $2, 4) RETURNING id`,
    [restaurantId, next.rows[0].number]
  );
  tableId = table.rows[0].id;
  const service = await pool.query(
    `INSERT INTO service_requests (restaurant_id, table_id, kind, created_at)
     VALUES ($1, $2, 'waiter', now() - interval '30 minutes') RETURNING id`,
    [restaurantId, tableId]
  );
  serviceRequestId = service.rows[0].id;
});

afterAll(async () => {
  if (shiftId) await pool.query("DELETE FROM alert_log WHERE kind = 'cash_short' AND subject_key = $1", [shiftId]);
  if (serviceRequestId) {
    await pool.query("DELETE FROM alert_log WHERE kind = 'service_request' AND subject_key = $1", [serviceRequestId]);
    await pool.query("DELETE FROM service_requests WHERE id = $1", [serviceRequestId]);
  }
  if (shiftId) await pool.query("DELETE FROM shifts WHERE id = $1", [shiftId]);
  if (tableId) await pool.query("DELETE FROM tables WHERE id = $1", [tableId]);
  if (restaurantId) await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]);
  if (smtpServer) smtpServer.close();
  await pool.end();
});

describe("manager alerts", () => {
  it("mails a cash difference and an open table call once per cooldown", async () => {
    const first = await runAlertSweep(restaurantId);
    expect(first.sent).toBeGreaterThanOrEqual(2);
    expect(mails).toBeGreaterThanOrEqual(2);

    const log = await pool.query(
      "SELECT kind, subject_key FROM alert_log WHERE restaurant_id = $1",
      [restaurantId]
    );
    const kinds = log.rows.map((r) => `${r.kind}:${r.subject_key}`);
    expect(kinds).toContain(`cash_short:${shiftId}`);
    expect(kinds).toContain(`service_request:${serviceRequestId}`);

    // A second sweep inside the window finds nothing to send.
    const mailsBefore = mails;
    const second = await runAlertSweep(restaurantId);
    expect(second.sent).toBe(0);
    expect(second.skipped).toBeGreaterThanOrEqual(2);
    expect(mails).toBe(mailsBefore);
  });

  it("shows the same sweep on the manager endpoint", async () => {
    const res = await request(app)
      .post("/api/settings/alerts/run")
      .set(auth(managerToken));
    expect(res.status).toBe(200);
    expect(res.body.result).toBeTruthy();
    expect(typeof res.body.result.sent).toBe("number");
  });

  it("keeps a disabled trigger quiet", async () => {
    const saved = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [restaurantId]);
    const settings = saved.rows[0].settings;
    settings.alerts.cash_short = false;
    settings.alerts.service_request = false;
    await pool.query("UPDATE restaurants SET settings = $2::jsonb WHERE id = $1", [
      restaurantId,
      JSON.stringify(settings),
    ]);
    try {
      const res = await runAlertSweep(restaurantId);
      expect(res.sent).toBe(0);
    } finally {
      settings.alerts.cash_short = true;
      settings.alerts.service_request = true;
      await pool.query("UPDATE restaurants SET settings = $2::jsonb WHERE id = $1", [
        restaurantId,
        JSON.stringify(settings),
      ]);
    }
  });
});
