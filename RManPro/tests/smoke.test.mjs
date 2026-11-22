// RMan smoke test — يحتاج PostgreSQL مهيأ بالـ seed:  sh database/migrate.sh --with-seed
// التشغيل:  cd backend && npm test     (يقرأ DATABASE_URL و JWT_SECRET من البيئة)
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";

process.env.LOG_LEVEL ??= "silent";
const require = createRequire(import.meta.url);
const app = require("../backend/src/app.js");
const { closePool } = require("../backend/src/db/pool.js");

let server;
let base;

before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await closePool();
});

const call = (path, { method = "GET", token, body } = {}) =>
  fetch(base + path, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

const login = (phone, password) =>
  call("/api/auth/login", { method: "POST", body: { phone, password } });

test("health reports database up", async () => {
  const res = await call("/health");
  assert.equal(res.status, 200);
  assert.equal((await res.json()).db.status, "up");
});

test("API requires a token", async () => {
  assert.equal((await call("/api/tables")).status, 401);
});

test("unknown API route returns JSON 404 (after auth)", async () => {
  const { access_token } = await (await login("0501111111", "Admin@1234")).json();
  assert.equal((await call("/api/nope", { token: access_token })).status, 404);
});

test("admin password login, no hash leaked", async () => {
  const res = await login("0501111111", "Admin@1234");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.access_token && body.refresh_token);
  assert.equal(body.user.role, "admin");
  assert.equal(JSON.stringify(body).includes("hash"), false);
});

test("cashier PIN login works, wrong secret is rejected", async () => {
  assert.equal((await login("0503333333", "123456")).status, 200);
  assert.equal((await login("0503333333", "000000")).status, 401);
});

test("refresh token rotates once; reuse is rejected", async () => {
  const { refresh_token } = await (await login("0502222222", "Admin@1234")).json();
  const first = await call("/api/auth/refresh", { method: "POST", body: { refresh_token } });
  assert.equal(first.status, 200);
  const reuse = await call("/api/auth/refresh", { method: "POST", body: { refresh_token } });
  assert.equal(reuse.status, 401);
});

test("authenticated read works and static frontend is served", async () => {
  const { access_token } = await (await login("0501111111", "Admin@1234")).json();
  const tables = await call("/api/tables", { token: access_token });
  assert.equal(tables.status, 200);
  assert.ok(Array.isArray((await tables.json()).tables));
  const page = await call("/login.html");
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes("/js/login.js"));
});
