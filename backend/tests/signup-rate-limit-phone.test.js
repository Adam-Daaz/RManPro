"use strict";

/**
 * Signup and resend also have a per-phone ceiling, so changing the IP does not
 * give one phone a fresh budget. The resend answer stays generic on 429.
 */

process.env.SELF_SERVE_SIGNUP_ENABLED = "true";
process.env.SIGNUP_IP_RATE_LIMIT_MAX = "100000";
process.env.SIGNUP_PHONE_RATE_LIMIT_MAX = "2";
process.env.RESEND_IP_RATE_LIMIT_MAX = "100000";
process.env.RESEND_PHONE_RATE_LIMIT_MAX = "2";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");

afterAll(async () => {
  await adminPool.end();
});

describe("per-phone limits on signup and resend", () => {
  it("stops repeated signup calls for the same phone", async () => {
    const phone = "0500000099";
    const statuses = [];
    for (let i = 0; i < 3; i += 1) {
      const res = await request(app).post("/api/tenants/signup").send({ adminPhone: phone });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([400, 400, 429]);
  });

  it("does not spend another phone's budget", async () => {
    const res = await request(app)
      .post("/api/tenants/signup")
      .send({ adminPhone: "0500000098" });
    expect(res.status).toBe(400);
  });

  it("stops repeated resend calls for the same phone", async () => {
    const phone = "0500000097";
    const statuses = [];
    for (let i = 0; i < 3; i += 1) {
      const res = await request(app).post("/api/tenants/resend-verification").send({ phone });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([200, 200, 429]);
  });
});
