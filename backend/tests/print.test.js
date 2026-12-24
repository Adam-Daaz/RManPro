"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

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
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("print", () => {
  it("creates a queued print job", async () => {
    const res = await request(app)
      .post("/api/print/jobs")
      .set(auth())
      .send({ type: "receipt", station: "cashier", payload: { foo: "bar" } });
    expect(res.status).toBe(201);
    expect(res.body.print_job.status).toBe("queued");
  });

  it("lists print jobs", async () => {
    const res = await request(app).get("/api/print/jobs").set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.print_jobs)).toBe(true);
  });

  it("gets a print job by id", async () => {
    const create = await request(app)
      .post("/api/print/jobs")
      .set(auth())
      .send({ type: "receipt", station: "cashier" });
    const id = create.body.print_job.id;
    const res = await request(app).get(`/api/print/jobs/${id}`).set(auth());
    expect(res.status).toBe(200);
    expect(res.body.print_job.id).toBe(id);
  });

  it("updates status to printing", async () => {
    const create = await request(app)
      .post("/api/print/jobs")
      .set(auth())
      .send({ type: "receipt", station: "cashier" });
    const id = create.body.print_job.id;
    const res = await request(app)
      .patch(`/api/print/jobs/${id}`)
      .set(auth())
      .send({ status: "printing" });
    expect(res.status).toBe(200);
    expect(res.body.print_job.status).toBe("printing");
  });

  it("rejects invalid type", async () => {
    const res = await request(app)
      .post("/api/print/jobs")
      .set(auth())
      .send({ type: "nope", station: "cashier" });
    expect(res.status).toBe(400);
  });
});