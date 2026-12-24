"use strict";

const net = require("node:net");
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const { processDueSchedules } = require("../src/controllers/email-schedules");

let token;
let smtpPort;
let smtpServer;
const received = [];

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;

  // tiny SMTP sink
  smtpServer = net.createServer((socket) => {
    socket.write("220 fake smtp\r\n");
    let buf = "";
    socket.on("data", (chunk) => {
      buf += chunk.toString();
      if (buf.includes("\r\n.\r\n")) {
        received.push(buf);
        socket.write("250 queued\r\n");
        buf = "";
      } else if (/^EHLO/i.test(buf.trim())) {
        socket.write("250-ok\r\n250 AUTH LOGIN\r\n");
        buf = "";
      } else if (/^AUTH LOGIN/i.test(buf.trim())) {
        socket.write("334 dXNlcm5hbWU6\r\n");
        buf = "";
      } else if (/^[A-Za-z0-9+/=]+\r\n$/.test(buf) && !buf.includes("MAIL")) {
        socket.write("334 UGFzc3dvcmQ6\r\n");
        buf = "";
      } else if (/^[A-Za-z0-9+/=]+\r\n$/.test(buf)) {
        socket.write("235 auth ok\r\n");
        buf = "";
      } else if (/^MAIL FROM/i.test(buf.trim())) {
        socket.write("250 sender ok\r\n");
        buf = "";
      } else if (/^RCPT TO/i.test(buf.trim())) {
        socket.write("250 recipient ok\r\n");
        buf = "";
      } else if (/^DATA/i.test(buf.trim())) {
        socket.write("354 go ahead\r\n");
        buf = "";
      } else if (/^QUIT/i.test(buf.trim())) {
        socket.write("221 bye\r\n");
        socket.end();
        buf = "";
      }
    });
  });
  await new Promise((resolve) => {
    smtpServer.listen(0, "127.0.0.1", () => {
      smtpPort = smtpServer.address().port;
      resolve();
    });
  });

  // configure SMTP settings to point at fake server
  await request(app)
    .patch("/api/settings/smtp")
    .set({ Authorization: `Bearer ${token}` })
    .send({
      smtp: {
        enabled: true,
        host: "127.0.0.1",
        port: smtpPort,
        secure: false,
        user: "u",
        password: "p",
        from: "from@example.com",
      },
    });
});

afterAll(async () => {
  await pool.query("DELETE FROM email_schedules");
  await pool.query("UPDATE restaurants SET settings = '{}'::jsonb");
  smtpServer.close();
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("email schedules", () => {
  it("requires auth", async () => {
    const res = await request(app).get("/api/settings/email-schedules");
    expect(res.status).toBe(401);
  });

  it("creates, lists, updates, runs and deletes a schedule", async () => {
    const created = await request(app)
      .post("/api/settings/email-schedules")
      .set(auth())
      .send({ recipient_email: "admin@example.com", report: "sales", period: "day", hour_utc: 1 });
    expect(created.status).toBe(201);
    const id = created.body.schedule.id;
    expect(created.body.schedule.next_run_at).toBeTruthy();

    const list = await request(app).get("/api/settings/email-schedules").set(auth());
    expect(list.status).toBe(200);
    expect(list.body.schedules.some((s) => s.id === id)).toBe(true);

    const updated = await request(app)
      .patch(`/api/settings/email-schedules/${id}`)
      .set(auth())
      .send({ enabled: false, hour_utc: 2 });
    expect(updated.status).toBe(200);
    expect(updated.body.schedule.enabled).toBe(false);

    // re-enable and run now
    await request(app).patch(`/api/settings/email-schedules/${id}`).set(auth()).send({ enabled: true });
    const run = await request(app).post(`/api/settings/email-schedules/${id}/run`).set(auth());
    expect(run.status).toBe(200);
    expect(run.body.result.ok).toBe(true);

    // wait a bit for fake server to receive
    await new Promise((r) => setTimeout(r, 200));
    expect(received.length).toBeGreaterThan(0);
    expect(received[0]).toContain("admin@example.com");

    const del = await request(app).delete(`/api/settings/email-schedules/${id}`).set(auth());
    expect(del.status).toBe(200);
  });

  it("processes due schedules via worker", async () => {
    const created = await request(app)
      .post("/api/settings/email-schedules")
      .set(auth())
      .send({ recipient_email: "x@example.com", hour_utc: 0 });
    const id = created.body.schedule.id;
    // force due
    await pool.query("UPDATE email_schedules SET next_run_at = now() - interval '1 minute' WHERE id = $1", [id]);
    const out = await processDueSchedules(new Date());
    expect(out.processed).toBeGreaterThanOrEqual(1);
    await request(app).delete(`/api/settings/email-schedules/${id}`).set(auth());
  });

  it("rejects invalid recipient", async () => {
    const res = await request(app)
      .post("/api/settings/email-schedules")
      .set(auth())
      .send({ recipient_email: "not-an-email" });
    expect(res.status).toBe(400);
  });
});