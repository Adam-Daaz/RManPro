"use strict";

/**
 * The fresh-install check script must accept a clean server and reject a
 * server where sign-in works before the first admin, or where a "fresh"
 * database already has menu items.
 */

const http = require("node:http");
const path = require("node:path");
const { execFile } = require("node:child_process");

const SCRIPT = path.join(__dirname, "..", "scripts", "fresh-install-check.js");

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function run(url, mode) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [SCRIPT, mode],
      { env: { ...process.env, BASE_URL: url } },
      (err, stdout, stderr) => resolve({ code: err ? err.code || 1 : 0, stdout, stderr })
    );
  });
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function handlerFor(state) {
  return (req, res) => {
    if (req.url === "/health") {
      return json(res, 200, { status: "ok", db: { status: "up" } });
    }
    if (req.url === "/api/auth/login" && req.method === "POST") {
      if (!state.adminExists) return json(res, 401, { error: { code: "unauthorized" } });
      return json(res, 200, { access_token: "tok", user: { role: "admin" } });
    }
    if (req.url === "/api/menu") {
      const categories = state.menuItems.length ? [{ id: "cat", items: state.menuItems }] : [];
      return json(res, 200, { categories });
    }
    if (req.url === "/api/tables") return json(res, 200, { tables: state.tables });
    return json(res, 404, {});
  };
}

describe("fresh install check script", () => {
  it("accepts a clean empty database before the first admin", async () => {
    const state = { adminExists: false, menuItems: [], tables: [] };
    const { server, url } = await startServer(handlerFor(state));
    try {
      const res = await run(url, "empty");
      expect(res.stderr).toBe("");
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("fresh-install empty check passed");
    } finally {
      server.close();
    }
  });

  it("rejects a database where login already works before create-admin", async () => {
    const state = { adminExists: true, menuItems: [], tables: [] };
    const { server, url } = await startServer(handlerFor(state));
    try {
      const res = await run(url, "empty");
      expect(res.code).toBe(1);
      expect(res.stderr).toContain("login worked before create-admin");
    } finally {
      server.close();
    }
  });

  it("accepts a ready install with an empty menu and tables", async () => {
    const state = { adminExists: true, menuItems: [], tables: [] };
    const { server, url } = await startServer(handlerFor(state));
    try {
      const res = await run(url, "ready");
      expect(res.stderr).toBe("");
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("fresh-install ready check passed");
    } finally {
      server.close();
    }
  });

  it("rejects a fresh database that already has demo menu items", async () => {
    const state = { adminExists: true, menuItems: [{ id: "x" }], tables: [] };
    const { server, url } = await startServer(handlerFor(state));
    try {
      const res = await run(url, "ready");
      expect(res.code).toBe(1);
      expect(res.stderr).toContain("empty menu");
    } finally {
      server.close();
    }
  });
});
