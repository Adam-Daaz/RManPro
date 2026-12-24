"use strict";

const request = require("supertest");
const app = require("../src/app");

describe("static frontend isolation", () => {
  it("serves the public login page without auth", async () => {
    const res = await request(app).get("/login.html");
    expect(res.status).toBe(200);
  });

  it("does not serve a tenant-specific upload path", async () => {
    const res = await request(app).get("/tenant-a/private.txt");
    expect([403, 404]).toContain(res.status);
  });
});
