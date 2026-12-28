"use strict";


// Fresh-install check for a new restaurant database (no demo data).
//
//   node scripts/fresh-install-check.js empty   after migrate, before create-admin
//   node scripts/fresh-install-check.js ready   after create-admin
//
// "empty": the server answers /health and refuses a login, because no account
// exists yet.
// "ready": the new admin can sign in and read the menu and tables (empty lists
// are fine on a fresh database).

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const PHONE = process.env.CHECK_PHONE || "0509999999";
const PASSWORD = process.env.CHECK_PASSWORD || "FreshAdmin@1234";

function fail(message) {
  console.error("fresh-install-check failed:", message);
  process.exit(1);
}

async function request(method, url, body, token) {
  const res = await fetch(BASE + url, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch (err) {
    data = null;
  }
  return { status: res.status, data };
}

async function main() {
  const mode = process.argv[2] || "ready";
  if (!["empty", "ready"].includes(mode)) fail(`unknown mode ${mode} (use empty or ready)`);

  const health = await request("GET", "/health");
  if (health.status !== 200 || !health.data || health.data.status !== "ok") {
    fail(`/health returned HTTP ${health.status}`);
  }
  if (!health.data.db || health.data.db.status !== "up") fail("database is not up");

  const login = await request("POST", "/api/auth/login", { phone: PHONE, password: PASSWORD });

  if (mode === "empty") {
    if (login.status === 200) fail("login worked before create-admin");
    if (![400, 401].includes(login.status)) {
      fail(`expected a refused login before create-admin, got HTTP ${login.status}`);
    }
    console.log("fresh-install empty check passed");
    return;
  }

  if (login.status !== 200 || !login.data || !login.data.access_token) {
    fail(`login failed after create-admin: HTTP ${login.status}`);
  }
  const token = login.data.access_token;
  const user = login.data.user || {};
  if (user.role !== "admin") fail(`new user role is ${user.role}, expected admin`);

  const menu = await request("GET", "/api/menu", null, token);
  if (menu.status !== 200) fail(`GET /api/menu returned HTTP ${menu.status}`);
  const tables = await request("GET", "/api/tables", null, token);
  if (tables.status !== 200) fail(`GET /api/tables returned HTTP ${tables.status}`);
  const categories = Array.isArray(menu.data)
    ? menu.data
    : (menu.data && menu.data.categories) || [];
  const items = categories.reduce(
    (list, cat) => list.concat(Array.isArray(cat.items) ? cat.items : []),
    []
  );
  if (categories.length !== 0 || items.length !== 0) {
    fail("a fresh database should start with an empty menu");
  }
  const tableList = Array.isArray(tables.data)
    ? tables.data
    : (tables.data && tables.data.tables) || [];
  if (tableList.length !== 0) fail("a fresh database should start with no tables");

  console.log("fresh-install ready check passed");
}

main().catch((err) => fail(err.message));
