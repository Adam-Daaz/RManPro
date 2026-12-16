"use strict";

/**
 * The app version has one source: backend/package.json.
 * The frontend reads it from /api/version and the API docs follow it too.
 */

const fs = require("node:fs");
const path = require("node:path");
const request = require("supertest");
const app = require("../src/app");
const config = require("../src/config");

const ROOT = path.join(__dirname, "..", "..");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");

describe("single version source", () => {
  const pkg = JSON.parse(read("backend/package.json"));

  it("uses the package version in config and /api/version", async () => {
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(config.version).toBe(pkg.version);

    const res = await request(app).get("/api/version");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ version: pkg.version });
  });

  it("serves the OpenAPI spec with the same version", async () => {
    const res = await request(app).get("/api/docs/openapi.yaml");
    expect(res.status).toBe(200);
    expect(res.text).toContain(`version: ${pkg.version}`);
  });

  it("does not hard-code the version in the login page or nav script", () => {
    const loginHtml = read("frontend/login.html");
    const loginJs = read("frontend/js/login.js");
    const navJs = read("frontend/js/nav.js");

    expect(loginHtml).not.toMatch(/v0\.\d+\.\d+/);
    expect(loginJs).toContain("/api/version");
    expect(navJs).toContain("/api/version");
    expect(navJs).not.toMatch(/const APP_VERSION\s*=\s*"\d+\.\d+\.\d+"/);
  });
});
