"use strict";

/**
 * The support impersonation and tenant export endpoints were removed. They
 * must stay gone until platform-operator permissions exist.
 */

const request = require("supertest");
const app = require("../src/app");

const SECRET = "test-provision-secret";

beforeAll(() => {
  process.env.TENANT_PROVISION_SECRET = SECRET;
});

describe("removed tenant support endpoints", () => {
  it("POST /api/auth/impersonate returns 404", async () => {
    const res = await request(app)
      .post("/api/auth/impersonate")
      .set("x-tenant-provision-secret", SECRET)
      .send({ restaurant_id: "a0000000-0000-0000-0000-000000000001" });
    expect(res.status).toBe(404);
  });

  it("GET /api/tenants/:id/export returns 404", async () => {
    const res = await request(app)
      .get("/api/tenants/a0000000-0000-0000-0000-000000000001/export")
      .set("x-tenant-provision-secret", SECRET);
    expect(res.status).toBe(404);
  });
});
