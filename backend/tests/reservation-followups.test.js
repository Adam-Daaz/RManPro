"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const { sendReservationReminders } = require("../src/controllers/reservations");

jest.mock("../src/services/email", () => ({
  sendEmail: jest.fn().mockResolvedValue({ ok: true }),
}));
const { sendEmail } = require("../src/services/email");

const pool = adminPool;
let token;
let restaurantId;
let branchId;
let originalSettings;
const createdReservationIds = [];

const auth = () => ({ Authorization: `Bearer ${token}` });

function riyadhDayOf(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function riyadhDayPlus(days) {
  return riyadhDayOf(new Date(Date.now() + days * 24 * 60 * 60 * 1000));
}

beforeAll(async () => {
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error(`login failed: ${login.status}`);
  token = login.body.access_token;
  restaurantId = login.body.user.restaurant_id;

  const settings = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [restaurantId]);
  originalSettings = settings.rows[0].settings || {};

  const branch = await pool.query(
    "INSERT INTO branches (restaurant_id, name) VALUES ($1, $2) RETURNING id",
    [restaurantId, "Report Branch " + String(Date.now()).slice(-5)]
  );
  branchId = branch.rows[0].id;
});

afterAll(async () => {
  await pool.query(
    "UPDATE restaurants SET settings = $1::jsonb WHERE id = $2",
    [JSON.stringify(originalSettings), restaurantId]
  );
  if (createdReservationIds.length) {
    await pool.query("DELETE FROM table_reservations WHERE id = ANY($1::uuid[])", [
      createdReservationIds,
    ]);
  }
  if (branchId) {
    await pool.query("DELETE FROM table_reservations WHERE branch_id = $1", [branchId]);
    await pool.query("DELETE FROM branches WHERE id = $1", [branchId]);
  }
  await pool.end();
});

describe("guest reservation reminders (Phase 15)", () => {
  it("emails the guest once, falls back to the owner inbox, and keeps guest_email", async () => {
    sendEmail.mockClear();
    await pool.query(
      "UPDATE restaurants SET settings = $1::jsonb WHERE id = $2",
      [
        JSON.stringify({
          ...originalSettings,
          smtp: { host: "smtp.test.local" },
          alerts: { email: "owner@test.local" },
          reservation_reminder_hours: 24,
        }),
        restaurantId,
      ]
    );

    const when = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const guest = await request(app)
      .post("/api/reservations")
      .set(auth())
      .send({
        guest_name: "Guest With Email",
        guest_email: "guest@example.com",
        party_size: 2,
        reserved_at: when,
      });
    expect(guest.status).toBe(201);
    createdReservationIds.push(guest.body.reservation.id);
    expect(guest.body.reservation.guest_email).toBe("guest@example.com");

    const noEmail = await request(app)
      .post("/api/reservations")
      .set(auth())
      .send({
        guest_name: "Guest Without Email",
        party_size: 2,
        reserved_at: when,
      });
    expect(noEmail.status).toBe(201);
    createdReservationIds.push(noEmail.body.reservation.id);

    const first = await sendReservationReminders(new Date());
    expect(first).toBeGreaterThanOrEqual(2);

    const recipients = sendEmail.mock.calls.map((call) => call[1].to);
    expect(recipients).toContain("guest@example.com");
    expect(recipients).toContain("owner@test.local");

    const sent = await pool.query(
      "SELECT reminder_sent FROM table_reservations WHERE id = ANY($1::uuid[])",
      [[guest.body.reservation.id, noEmail.body.reservation.id]]
    );
    expect(sent.rows.every((row) => row.reminder_sent === true)).toBe(true);

    const callsAfterFirst = sendEmail.mock.calls.length;
    await sendReservationReminders(new Date());
    expect(sendEmail.mock.calls.length).toBe(callsAfterFirst);

    // The reservation list carries the guest email for the cashier screen.
    // Use the reservation's own Riyadh day: late at night now + 2h is tomorrow.
    const date = riyadhDayOf(new Date(when));
    const list = await request(app).get(`/api/reservations?date=${date}`).set(auth());
    expect(list.status).toBe(200);
    const listed = list.body.reservations.find((r) => r.id === guest.body.reservation.id);
    expect(listed.guest_email).toBe("guest@example.com");
  });

  it("still sends a guest reminder when the restaurant has no owner alert inbox", async () => {
    sendEmail.mockClear();
    await pool.query(
      "UPDATE restaurants SET settings = $1::jsonb WHERE id = $2",
      [
        JSON.stringify({
          ...originalSettings,
          smtp: { host: "smtp.test.local" },
          alerts: {},
          reservation_reminder_hours: 24,
        }),
        restaurantId,
      ]
    );
    const when = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const created = await request(app)
      .post("/api/reservations")
      .set(auth())
      .send({
        guest_name: "Guest Only",
        guest_email: "guest-only@example.com",
        party_size: 2,
        reserved_at: when,
      });
    expect(created.status).toBe(201);
    createdReservationIds.push(created.body.reservation.id);

    await sendReservationReminders(new Date());
    expect(sendEmail.mock.calls.some((call) => call[1].to === "guest-only@example.com")).toBe(true);
  });
});

describe("no-show analytics filters (Phase 17)", () => {
  it("returns counts and rates by day and by branch with the branch name", async () => {
    const branchName = (
      await pool.query("SELECT name FROM branches WHERE id = $1", [branchId])
    ).rows[0].name;

    const rows = [
      { name: "NS Day1 A", when: "2031-05-01T12:00:00+03:00", status: "no_show" },
      { name: "NS Day1 B", when: "2031-05-01T13:00:00+03:00", status: "requested" },
      { name: "NS Day2 A", when: "2031-05-02T12:00:00+03:00", status: "no_show" },
    ];
    const ids = [];
    for (const row of rows) {
      const created = await request(app)
        .post("/api/reservations")
        .set(auth())
        .send({
          guest_name: row.name,
          party_size: 2,
          reserved_at: row.when,
          branch_id: branchId,
        });
      expect(created.status).toBe(201);
      ids.push(created.body.reservation.id);
      if (row.status === "no_show") {
        const marked = await request(app)
          .patch(`/api/reservations/${created.body.reservation.id}`)
          .set(auth())
          .send({ status: "no_show" });
        expect(marked.status).toBe(200);
      }
    }

    const report = await request(app)
      .get(
        `/api/reservations/no-show-report?from=2031-05-01T00:00:00%2B03:00&to=2031-05-03T00:00:00%2B03:00&branch_id=${branchId}`
      )
      .set(auth());
    expect(report.status).toBe(200);
    expect(report.body.total).toBe(3);
    expect(report.body.no_show).toBe(2);
    expect(report.body.rate).toBeCloseTo(2 / 3, 5);

    const day1 = report.body.by_day.find((d) => String(d.day).startsWith("2031-05-01"));
    const day2 = report.body.by_day.find((d) => String(d.day).startsWith("2031-05-02"));
    expect(day1).toMatchObject({ total: 2, no_show: 1 });
    expect(day2).toMatchObject({ total: 1, no_show: 1 });

    const byBranch = report.body.by_branch.find((b) => b.branch_id === branchId);
    expect(byBranch).toMatchObject({ branch_name: branchName, total: 3, no_show: 2 });

    // A branch that is not this restaurant's is refused, not treated as empty.
    const otherBranch = await request(app)
      .get(
        `/api/reservations/no-show-report?from=2031-05-01T00:00:00%2B03:00&to=2031-05-03T00:00:00%2B03:00&branch_id=00000000-0000-0000-0000-000000000000`
      )
      .set(auth());
    expect(otherBranch.status).toBe(400);
    expect(otherBranch.body.error.code).toBe("validation_error");
  });
});
