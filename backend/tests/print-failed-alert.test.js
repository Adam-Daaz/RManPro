"use strict";

const request = require("supertest");

jest.mock("../src/ws/fanout", () => {
  const actual = jest.requireActual("../src/ws/fanout");
  return {
    ...actual,
    fanout: { ...actual.fanout, publish: jest.fn(), closeTenant: jest.fn() },
  };
});

const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const { fanout } = require("../src/ws/fanout");
const { notifyFailedPrintJobs } = require("../src/lib/print-alerts");

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";
let token;

async function insertJob({ status = "failed", attempts = 5, nextAttemptAt = null, alertedAt = null } = {}) {
  const marker = `alert-test-${Date.now()}-${Math.random()}`;
  const result = await pool.query(
    `INSERT INTO print_jobs
       (restaurant_id, type, station, payload, status, attempts, last_error,
        next_attempt_at, alerted_at)
     VALUES ($1, 'receipt', 'cashier', $2::jsonb, $3, $4, $5, $6, $7)
     RETURNING id`,
    [RESTAURANT, JSON.stringify({ marker }), status, attempts, marker, nextAttemptAt, alertedAt]
  );
  return { id: result.rows[0].id, marker };
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  // Announcements already queued from earlier suites would drown the asserts.
  await pool.query("UPDATE print_jobs SET alerted_at = now() WHERE alerted_at IS NULL");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  token = login.body.access_token;
});

beforeEach(() => {
  fanout.publish.mockClear();
});

afterAll(async () => {
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });
const announced = (ids) =>
  fanout.publish.mock.calls.filter(([, payload]) => ids.includes(payload?.job?.id));

describe("print:job_failed alerts", () => {
  it("announces an exhausted job once, to its restaurant room", async () => {
    const job = await insertJob();

    await notifyFailedPrintJobs();
    expect(announced([job.id])).toHaveLength(1);
    const [room, payload] = announced([job.id])[0];
    expect(room).toBe(`restaurant:${RESTAURANT}`);
    expect(payload.type).toBe("print:job_failed");
    expect(payload.job).toMatchObject({ id: job.id, attempts: 5, last_error: job.marker });

    // The marker column makes the scan idempotent.
    await notifyFailedPrintJobs();
    expect(announced([job.id])).toHaveLength(1);
  });

  it("leaves a job that still has an automatic retry scheduled alone", async () => {
    const job = await insertJob({
      attempts: 2,
      nextAttemptAt: new Date(Date.now() + 30_000),
    });

    await notifyFailedPrintJobs();
    expect(announced([job.id])).toHaveLength(0);
  });

  it("lets a manager retry an exhausted job and arms the next alert", async () => {
    const job = await insertJob({ attempts: 5, alertedAt: new Date() });

    const retry = await request(app).post(`/api/print/jobs/${job.id}/retry`).set(auth());
    expect(retry.status).toBe(200);
    expect(retry.body.print_job.status).toBe("queued");
    // A fresh budget: five more automatic attempts before the next alert.
    expect(retry.body.print_job.attempts).toBe(0);

    const row = await pool.query("SELECT alerted_at FROM print_jobs WHERE id = $1", [job.id]);
    expect(row.rows[0].alerted_at).toBeNull();
  });
});
