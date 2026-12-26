"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const { pollPrintJobs, retryDelaySeconds } = require("../../print-agent/worker-core");

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";
const createdJobIds = [];
let token;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
});

afterAll(async () => {
  if (createdJobIds.length) {
    await pool.query("DELETE FROM print_jobs WHERE id = ANY($1::uuid[])", [createdJobIds]);
  }
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

async function insertJob({ status = "queued", attempts = 0, nextAttemptAt = null } = {}) {
  const result = await pool.query(
    `INSERT INTO print_jobs
       (restaurant_id, type, station, payload, status, attempts, next_attempt_at)
     VALUES ($1, 'receipt', 'cashier', $2::jsonb, $3, $4, $5)
     RETURNING id`,
    [
      RESTAURANT,
      JSON.stringify({ order_number: "RETRY-1", items: [{ name: "Tea", qty: 1, line_total: 5 }] }),
      status,
      attempts,
      nextAttemptAt,
    ]
  );
  createdJobIds.push(result.rows[0].id);
  return result.rows[0].id;
}

function fakeTransport(behaviour) {
  const calls = [];
  return {
    mode: "test",
    calls,
    async print(job, buffer) {
      calls.push(job.id);
      if (behaviour === "fail") throw new Error("printer offline");
      return { transport: "test", bytes: buffer.length };
    },
  };
}

async function jobRow(id) {
  const result = await pool.query(
    `SELECT status, attempts, last_error, next_attempt_at, printed_at,
            next_attempt_at > now() AS due_later,
            EXTRACT(EPOCH FROM (next_attempt_at - now()))::int AS seconds_away
       FROM print_jobs WHERE id = $1`,
    [id]
  );
  return result.rows[0];
}

describe("print agent retry backoff", () => {
  it("uses a growing delay per attempt and caps at the last step", () => {
    expect(retryDelaySeconds(0)).toBe(10);
    expect(retryDelaySeconds(1)).toBe(10);
    expect(retryDelaySeconds(2)).toBe(30);
    expect(retryDelaySeconds(3)).toBe(60);
    expect(retryDelaySeconds(4)).toBe(120);
    expect(retryDelaySeconds(9)).toBe(120);
  });

  it("prints a queued ticket once and clears its retry schedule", async () => {
    const id = await insertJob({ nextAttemptAt: new Date(Date.now() - 1000) });
    const transport = fakeTransport("ok");

    const results = await pollPrintJobs({ pool, transport, restaurantId: RESTAURANT, batchSize: 1000 });

    const mine = results.find((r) => r.job.id === id);
    expect(mine).toBeDefined();
    expect(mine.ok).toBe(true);
    expect(mine.attempt).toBe(1);
    expect(transport.calls.filter((jobId) => jobId === id)).toHaveLength(1);

    const row = await jobRow(id);
    expect(row.status).toBe("printed");
    expect(row.attempts).toBe(1);
    expect(row.printed_at).not.toBeNull();
    expect(row.next_attempt_at).toBeNull();
  });

  it("schedules a failed job for later instead of retrying immediately", async () => {
    const id = await insertJob();
    const transport = fakeTransport("fail");

    const first = await pollPrintJobs({ pool, transport, restaurantId: RESTAURANT, batchSize: 1000 });
    const firstMine = first.find((r) => r.job.id === id);
    expect(firstMine.ok).toBe(false);
    expect(firstMine.retryInSeconds).toBe(10);

    const failedRow = await jobRow(id);
    expect(failedRow.status).toBe("failed");
    expect(failedRow.attempts).toBe(1);
    expect(failedRow.last_error).toBe("printer offline");
    expect(failedRow.due_later).toBe(true);
    expect(failedRow.seconds_away).toBeGreaterThan(5);

    // A poll inside the backoff window must not touch the job again.
    const second = await pollPrintJobs({ pool, transport, restaurantId: RESTAURANT, batchSize: 1000 });
    expect(second.find((r) => r.job.id === id)).toBeUndefined();
    expect(transport.calls.filter((jobId) => jobId === id)).toHaveLength(1);
    expect((await jobRow(id)).attempts).toBe(1);
  });

  it("retries once the backoff has elapsed, with the longer delay", async () => {
    const id = await insertJob();
    const failing = fakeTransport("fail");

    await pollPrintJobs({ pool, transport: failing, restaurantId: RESTAURANT, batchSize: 1000 });
    await pool.query("UPDATE print_jobs SET next_attempt_at = now() - interval '1 second' WHERE id = $1", [id]);

    const results = await pollPrintJobs({ pool, transport: failing, restaurantId: RESTAURANT, batchSize: 1000 });
    const mine = results.find((r) => r.job.id === id);
    expect(mine.ok).toBe(false);
    expect(mine.attempt).toBe(2);
    expect(mine.retryInSeconds).toBe(30);

    const row = await jobRow(id);
    expect(row.attempts).toBe(2);
    expect(row.seconds_away).toBeGreaterThan(20);
  });

  it("stops automatic retries after five attempts", async () => {
    const id = await insertJob({ status: "failed", attempts: 5, nextAttemptAt: new Date(Date.now() - 1000) });
    const transport = fakeTransport("ok");

    const results = await pollPrintJobs({ pool, transport, restaurantId: RESTAURANT, batchSize: 1000 });

    expect(results.find((r) => r.job.id === id)).toBeUndefined();
    expect(transport.calls).not.toContain(id);
    const row = await jobRow(id);
    expect(row.status).toBe("failed");
    expect(row.attempts).toBe(5);
  });

  it("manual retry makes an exhausted job due immediately", async () => {
    const id = await insertJob({ status: "failed", attempts: 4, nextAttemptAt: null });
    await pool.query("UPDATE print_jobs SET next_attempt_at = now() + interval '2 hours' WHERE id = $1", [id]);

    const retry = await request(app).post(`/api/print/jobs/${id}/retry`).set(auth());
    expect(retry.status).toBe(200);
    expect(retry.body.print_job.status).toBe("queued");
    expect(retry.body.print_job.attempts).toBe(5);

    const transport = fakeTransport("ok");
    const results = await pollPrintJobs({ pool, transport, restaurantId: RESTAURANT, batchSize: 1000 });
    expect(results.find((r) => r.job.id === id).ok).toBe(true);
    expect((await jobRow(id)).status).toBe("printed");
  });

  it("accepts status and reprint_reason in one update", async () => {
    const create = await request(app)
      .post("/api/print/jobs")
      .set(auth())
      .send({ type: "receipt", station: "cashier", payload: { order_number: "RETRY-2" } });
    expect(create.status).toBe(201);
    const id = create.body.print_job.id;
    createdJobIds.push(id);

    const res = await request(app)
      .patch(`/api/print/jobs/${id}`)
      .set(auth())
      .send({ status: "failed", last_error: "paper jam", reprint_reason: "customer copy" });

    expect(res.status).toBe(200);
    expect(res.body.print_job.reprint_reason).toBe("customer copy");
    expect(res.body.print_job.status).toBe("queued");
  });
});
