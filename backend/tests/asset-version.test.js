"use strict";

/**
 * Asset URLs get the app version from the server, not from hand-edited HTML.
 * One version bump in backend/package.json must reach every page.
 */

const fs = require("node:fs");
const path = require("node:path");
const request = require("supertest");
const app = require("../src/app");

const ROOT = path.join(__dirname, "..", "..");
const FRONTEND = path.join(ROOT, "frontend");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "backend", "package.json"), "utf8"));
const PAGES = fs.readdirSync(FRONTEND).filter((name) => name.endsWith(".html"));

describe("asset version is filled by the server", () => {
  it("finds the pages", () => {
    expect(PAGES).toEqual(expect.arrayContaining(["login.html", "pos.html", "kds.html"]));
  });

  it("no page hard-codes an asset version", () => {
    for (const page of PAGES) {
      const html = fs.readFileSync(path.join(FRONTEND, page), "utf8");
      expect(html).not.toMatch(/[?&]v=\d+\.\d+\.\d+/);
    }
  });

  it("every page with assets uses the version token", () => {
    for (const page of PAGES) {
      const html = fs.readFileSync(path.join(FRONTEND, page), "utf8");
      expect(html).toContain("__ASSET_VERSION__");
    }
  });

  it("serves pos.html with the current version in its asset links", async () => {
    const res = await request(app).get("/pos.html");
    expect(res.status).toBe(200);
    expect(res.text).toContain(`/js/pos.js?v=${pkg.version}`);
    expect(res.text).toContain(`/css/app.css?v=${pkg.version}`);
    expect(res.text).not.toContain("__ASSET_VERSION__");
    expect(res.headers["cache-control"]).toBe("no-cache");
  });

  it("serves the root page with the current version", async () => {
    const res = await request(app).get("/");
    expect(res.status).toBe(200);
    expect(res.text).toContain(`/js/i18n.js?v=${pkg.version}`);
    expect(res.text).not.toContain("__ASSET_VERSION__");
  });

  it("revalidates CSS instead of keeping it for an hour", async () => {
    const res = await request(app).get("/css/app.css");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-cache");
  });

  it("still returns 404 for a missing page", async () => {
    const res = await request(app).get("/no-such-page.html");
    expect(res.status).toBe(404);
  });
});
