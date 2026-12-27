"use strict";

/**
 * The old support impersonation path stays removed. Tenant support routes are
 * behind the platform operator guard: the old provision secret is gone.
 */

const request = require("supertest");
const app = require("../src/app");

const OLD_SECRET = "test-provision-secret";

describe("removed and replaced tenant support endpoints", () => {
  it("POST /api/auth/impersonate returns 404", async () => {
    const res = await request(app)
      .post("/api/auth/impersonate")
      .set("x-tenant-provision-secret", OLD_SECRET)
      .send({ restaurant_id: "a0000000-0000-0000-0000-000000000001" });
    expect(res.status).toBe(404);
  });

  it("rejects the old provision secret on tenant support routes", async () => {
    const exportRes = await request(app)
      .get("/api/tenants/a0000000-0000-0000-0000-000000000001/export")
      .set("x-tenant-provision-secret", OLD_SECRET);
    expect(exportRes.status).toBe(401);
    expect(exportRes.body.error.code).toBe("unauthenticated");

    const provisionRes = await request(app)
      .post("/api/tenants")
      .set("x-tenant-provision-secret", OLD_SECRET)
      .send({ name: "X", adminName: "A", adminPhone: "0500000099", adminPassword: "Password@1234" });
    expect(provisionRes.status).toBe(401);

    const archiveRes = await request(app)
      .post("/api/tenants/a0000000-0000-0000-0000-000000000001/archive")
      .set("x-tenant-provision-secret", OLD_SECRET);
    expect(archiveRes.status).toBe(401);
  });
});
