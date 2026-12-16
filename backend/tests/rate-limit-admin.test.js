"use strict";

/**
 * The shared API limiter stops a burst, but a signed-in admin skips it so the
 * management screens keep working during heavy use. A forged or non-admin
 * token does not skip the limit.
 */

process.env.API_RATE_LIMIT_MAX = "2";

const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../src/app");
const config = require("../src/config");

const tokenFor = (role) => jwt.sign({ sub: "u1", role }, config.jwtSecret);

describe("API rate limit and admins", () => {
  it("returns 429 after the burst limit for anonymous callers", async () => {
    const statuses = [];
    for (let i = 0; i < 3; i += 1) {
      statuses.push((await request(app).get("/api/no-such-route")).status);
    }
    expect(statuses).toEqual([404, 404, 429]);
  });

  it("lets a signed-in admin keep calling past the shared burst limit", async () => {
    const admin = tokenFor("admin");
    const statuses = [];
    for (let i = 0; i < 4; i += 1) {
      const res = await request(app)
        .get("/api/no-such-route")
        .set({ Authorization: `Bearer ${admin}` });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([404, 404, 404, 404]);
  });

  it("does not skip the limit for a non-admin token or a forged token", async () => {
    const cashier = tokenFor("cashier");
    const forged = jwt.sign({ sub: "u1", role: "admin" }, "wrong-secret");
    const res1 = await request(app)
      .get("/api/no-such-route")
      .set({ Authorization: `Bearer ${cashier}` });
    const res2 = await request(app)
      .get("/api/no-such-route")
      .set({ Authorization: `Bearer ${forged}` });
    expect(res1.status).toBe(429);
    expect(res2.status).toBe(429);
  });
});
