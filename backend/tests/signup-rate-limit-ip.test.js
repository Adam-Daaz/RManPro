"use strict";

/**
 * Public signup and resend routes have a per-IP ceiling, separate from the
 * shared API limiter, so one host cannot flood tenant creation or mail.
 */

process.env.SELF_SERVE_SIGNUP_ENABLED = "true";
process.env.SIGNUP_IP_RATE_LIMIT_MAX = "2";
process.env.SIGNUP_PHONE_RATE_LIMIT_MAX = "100000";
process.env.RESEND_IP_RATE_LIMIT_MAX = "2";
process.env.RESEND_PHONE_RATE_LIMIT_MAX = "100000";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");

afterAll(async () => {
  await adminPool.end();
});

describe("per-IP limits on signup and resend", () => {
  it("stops a burst of signup calls from one host", async () => {
    const statuses = [];
    for (let i = 0; i < 3; i += 1) {
      const res = await request(app)
        .post("/api/tenants/signup")
        .send({ adminPhone: `05ip${i}000000` });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([400, 400, 429]);

    const blocked = await request(app).post("/api/tenants/signup").send({});
    expect(blocked.body.error.code).toBe("rate_limited");
  });

  it("stops a burst of resend calls from one host", async () => {
    const statuses = [];
    for (let i = 0; i < 3; i += 1) {
      const res = await request(app)
        .post("/api/tenants/resend-verification")
        .send({ phone: `05rs${i}000000` });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([200, 200, 429]);
  });
});
