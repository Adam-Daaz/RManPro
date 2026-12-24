"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";
const createdIds = [];
let token;

const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app).post("/api/auth/login").send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
});

afterAll(async () => {
  if (createdIds.length) {
    await pool.query("DELETE FROM print_jobs WHERE id = ANY($1::uuid[])", [createdIds]);
  }
  await pool.end();
});

async function insertJob({ status, attempts = 0, minutesAgo = 0, error = null } = {}) {
  const res = await pool.query(
    `INSERT INTO print_jobs
       (restaurant_id, type, station, payload, status, attempts, last_error, updated_at, created_at)
     VALUES ($1, 'receipt', 'cashier', '{}'::jsonb, $2, $3, $4,
             now() - ($5 || ' minutes')::interval, now() - ($5 || ' minutes')::interval)
     RETURNING id`,
    [RESTAURANT, status, attempts, error, minutesAgo]
  );
  createdIds.push(res.rows[0].id);
  return res.rows[0].id;
}

async function jobRow(id) {
  const res = await pool.query(
    "SELECT status, attempts, last_error, alerted_at FROM print_jobs WHERE id = $1",
    [id]
  );
  return res.rows[0];
}

describe("print recovery", () => {
  it("lists failed jobs and stuck printing jobs, but not fresh printing jobs", async () => {
    const failed = await insertJob({ status: "failed", attempts: 5, minutesAgo: 30, error: "printer offline" });
    const stuck = await insertJob({ status: "printing", attempts: 1, minutesAgo: 10 });
    const fresh = await insertJob({ status: "printing", attempts: 1, minutesAgo: 1 });

    const res = await request(app).get("/api/print/recovery").set(auth());
    expect(res.status).toBe(200);
    expect(res.body.stale_minutes).toBe(5);
    const failedIds = res.body.failed.map((j) => j.id);
    const stuckIds = res.body.stuck.map((j) => j.id);
    expect(failedIds).toContain(failed);
    expect(stuckIds).toContain(stuck);
    expect(stuckIds).not.toContain(fresh);
    expect(failedIds).not.toContain(fresh);

    const bad = await request(app).get("/api/print/recovery?stale_minutes=0").set(auth());
    expect(bad.status).toBe(400);
  });

  it("requeues failed and stuck jobs together and resets exhausted attempts", async () => {
    const failed = await insertJob({ status: "failed", attempts: 5, minutesAgo: 30, error: "printer offline" });
    const partial = await insertJob({ status: "failed", attempts: 2, minutesAgo: 20, error: "paper out" });
    const stuck = await insertJob({ status: "printing", attempts: 1, minutesAgo: 10 });
    const fresh = await insertJob({ status: "printing", attempts: 1, minutesAgo: 1 });

    const res = await request(app)
      .post("/api/print/recovery")
      .set(auth())
      .send({ ids: [failed, partial, stuck, fresh] });
    expect(res.status).toBe(200);
    expect(res.body.recovered).toBe(3);

    expect(await jobRow(failed)).toMatchObject({ status: "queued", attempts: 0 });
    expect(await jobRow(partial)).toMatchObject({ status: "queued", attempts: 3 });
    expect(await jobRow(stuck)).toMatchObject({ status: "queued", attempts: 0 });
    expect((await jobRow(fresh)).status).toBe("printing");
  });

  it("lets a single stuck job be retried, but not a fresh printing job", async () => {
    const stuck = await insertJob({ status: "printing", attempts: 1, minutesAgo: 10 });
    const ok = await request(app).post(`/api/print/jobs/${stuck}/retry`).set(auth());
    expect(ok.status).toBe(200);
    expect(ok.body.print_job).toMatchObject({ status: "queued", attempts: 0 });

    const fresh = await insertJob({ status: "printing", attempts: 1, minutesAgo: 1 });
    const bad = await request(app).post(`/api/print/jobs/${fresh}/retry`).set(auth());
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("invalid_state");
  });

  it("validates stale_minutes on recovery", async () => {
    const res = await request(app).post("/api/print/recovery").set(auth()).send({ stale_minutes: 999 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("rejects an empty or malformed ids filter instead of recovering everything", async () => {
    const failed = await insertJob({ status: "failed", attempts: 5, minutesAgo: 30, error: "offline" });
    for (const ids of [[], ["not-a-uuid"], [123]]) {
      const res = await request(app).post("/api/print/recovery").set(auth()).send({ ids });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("validation_error");
    }
    expect((await jobRow(failed)).status).toBe("failed");
  });
});
