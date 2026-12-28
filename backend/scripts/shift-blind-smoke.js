"use strict";

/* global document, window */

// Real-browser check of the blind-count shift flow.
//
// It uses a temporary cashier and restores the shift settings at the end.
// The permanent demo staff are not modified: the temporary cashier is
// deactivated in the cleanup step.
//
// Usage: BASE_URL=http://localhost:3000 node scripts/shift-blind-smoke.js

const { chromium } = require("playwright");

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const ADMIN_PHONE = process.env.CHECK_PHONE || "0501111111";
const ADMIN_PASSWORD = process.env.CHECK_PASSWORD || "Admin@1234";
const CASHIER_PASSWORD = "Blind@1234";

function fail(message) {
  throw new Error(message);
}

async function api(token, method, url, body) {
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

async function login(phone, password) {
  const res = await api(null, "POST", "/api/auth/login", { phone, password });
  if (res.status !== 200 || !res.data || !res.data.access_token) {
    fail(`login failed for ${phone}: HTTP ${res.status}`);
  }
  return res.data.access_token;
}

async function closeAnyOpenShift(token) {
  const current = await api(token, "GET", "/api/shifts/current");
  const shift = current.data && current.data.shift;
  if (!shift) return;
  await api(token, "POST", `/api/shifts/${shift.id}/close`, { counted_cash: 0, difference_note: "تنظيف اختبار" });
}

async function main() {
  const adminToken = await login(ADMIN_PHONE, ADMIN_PASSWORD);

  const settings = await api(adminToken, "GET", "/api/settings/shifts");
  if (settings.status !== 200) fail(`could not read shift settings: HTTP ${settings.status}`);
  const originalBlind = settings.data.blind_count === true;

  const phone = "05" + String(Math.floor(Math.random() * 100000000)).padStart(8, "0");
  const created = await api(adminToken, "POST", "/api/staff", {
    name: "اختبار العد الأعمى",
    phone,
    role: "cashier",
    password: CASHIER_PASSWORD,
  });
  if (created.status !== 201 || !created.data || !created.data.staff) {
    fail(`could not create the temporary cashier: HTTP ${created.status}`);
  }
  const cashierId = created.data.staff.id;
  let cashierToken = null;
  let browser = null;

  try {
    const patched = await api(adminToken, "PATCH", "/api/settings/shifts", { blind_count: true });
    if (patched.status !== 200) fail(`could not enable blind_count: HTTP ${patched.status}`);

    cashierToken = await login(phone, CASHIER_PASSWORD);
    await closeAnyOpenShift(cashierToken);
    // Tests earlier in the suite may leave shifts open for other staff, and only
    // one open shift per restaurant is allowed. Close them as admin so this
    // cashier can open its own shift.
    const allShifts = await api(adminToken, "GET", "/api/shifts");
    for (const s of (allShifts.data && allShifts.data.shifts) || []) {
      if (s.status === "open") {
        await api(adminToken, "POST", `/api/shifts/${s.id}/close`, {
          counted_cash: 0,
          difference_note: "cleanup",
        });
      }
    }

    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();

    // Sign in through the real form.
    await page.goto(BASE + "/login.html", { waitUntil: "load", timeout: 30000 });
    await page.fill("#phone", phone);
    await page.fill("#password", CASHIER_PASSWORD);
    await Promise.all([
      page.waitForURL((url) => !url.pathname.endsWith("/login.html"), { timeout: 15000 }),
      page.click('#loginForm button[type="submit"]'),
    ]);

    // Open a shift with 200 opening cash.
    await page.goto(BASE + "/shifts.html", { waitUntil: "load", timeout: 30000 });
    await page.waitForSelector("#openBtn", { timeout: 10000 });
    await page.fill("#openingCash", "200");
    await page.click("#openBtn");
    await page.waitForFunction(
      () => document.getElementById("openShift") && document.getElementById("openShift").style.display !== "none",
      null,
      { timeout: 15000 }
    );

    // The API response must not carry the hidden drawer fields.
    const current = await api(cashierToken, "GET", "/api/shifts/current");
    const drawer = current.data && current.data.drawer;
    if (!drawer) fail("current shift has no drawer for the cashier");
    for (const field of ["expected_cash", "cash_sales", "cash_refunds", "cash_drops"]) {
      if (Object.prototype.hasOwnProperty.call(drawer, field)) {
        fail(`blind cashier drawer still has ${field}`);
      }
    }
    if (!Object.prototype.hasOwnProperty.call(drawer, "paid_out")) {
      fail("blind cashier drawer lost paid_out");
    }

    // The screen must hide the expected cash tile and the difference.
    const screen = await page.evaluate(() => ({
      expectedLabel: window.t("shift_expected_cash"),
      drawerText: document.getElementById("drawerGrid").innerText,
      blindVisible: document.getElementById("blindNote").style.display !== "none",
      closeDiff: document.getElementById("closeDiff").textContent.trim(),
    }));
    if (screen.drawerText.includes(screen.expectedLabel)) {
      fail("the cashier screen shows the expected cash tile in blind mode");
    }
    if (!screen.blindVisible) fail("blind note is not visible");
    if (screen.closeDiff !== "—") fail(`difference preview shows "${screen.closeDiff}" in blind mode`);

    // Record a paid-out of 15 and reload the page.
    const movement = await api(cashierToken, "POST", `/api/shifts/${current.data.shift.id}/cash-movements`, {
      kind: "paid_out",
      amount: 15,
      reason_code: "supplies",
    });
    if (movement.status !== 200 && movement.status !== 201) {
      fail(`cash movement failed: HTTP ${movement.status}`);
    }
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(
      () => document.getElementById("drawerGrid") && document.getElementById("drawerGrid").innerText.includes("15"),
      null,
      { timeout: 10000 }
    );

    // Close blind with no note: expected would be 185, counted 100, difference -85.
    await page.fill("#countedCash", "100");
    const beforeClose = await page.evaluate(() => document.getElementById("closeDiff").textContent.trim());
    if (beforeClose !== "—") fail(`difference preview shows "${beforeClose}" before close`);
    await page.click("#closeBtn");
    await page.waitForFunction(
      () => document.getElementById("noShift") && document.getElementById("noShift").style.display !== "none",
      null,
      { timeout: 15000 }
    );
    const msg = await page.evaluate(() => document.getElementById("msg").textContent.trim());
    if (msg.includes("85")) fail(`close message leaks the difference: ${msg}`);

    // The history table must not show the difference or the review badge.
    await page.waitForFunction(
      () => document.querySelectorAll("#historyBody tr").length > 0,
      null,
      { timeout: 10000 }
    );
    const history = await page.evaluate(() => {
      const tr = document.querySelector("#historyBody tr");
      return {
        text: tr ? tr.innerText : "",
        badges: document.querySelectorAll("#historyBody .badge-review").length,
        diffLabel: window.t("shift_difference"),
      };
    });
    if (history.badges !== 0) fail("history shows a review badge to the blind cashier");
    if (/-\s*85/.test(history.text) || /\b85(\.00)?\b/.test(history.text)) {
      fail(`history leaks the difference to the cashier: ${history.text}`);
    }

    // The cashier API list also hides the difference and the review flag.
    const cashierList = await api(cashierToken, "GET", "/api/shifts");
    const cashierRow = cashierList.data.shifts.find((s) => s.id === current.data.shift.id);
    if (!cashierRow) fail("closed shift missing from the cashier list");
    if (cashierRow.difference !== null) fail("cashier list still returns the difference");
    if (cashierRow.needs_review !== false) fail("cashier list still returns needs_review");

    // The manager sees the real difference and the review badge flag.
    const adminList = await api(adminToken, "GET", "/api/shifts");
    const adminRow = adminList.data.shifts.find((s) => s.id === current.data.shift.id);
    if (!adminRow) fail("closed shift missing from the manager list");
    if (Number(adminRow.difference) !== -85) fail(`manager difference is ${adminRow.difference}, expected -85`);
    if (adminRow.needs_review !== true) fail("manager row is not flagged needs_review");
  } finally {
    if (browser) await browser.close().catch(() => {});
    try {
      if (!cashierToken) cashierToken = await login(phone, CASHIER_PASSWORD);
      await closeAnyOpenShift(cashierToken);
    } catch (err) {
      console.error("cleanup: close shift failed:", err.message);
    }
    const restored = await api(adminToken, "PATCH", "/api/settings/shifts", { blind_count: originalBlind });
    if (restored.status !== 200) console.error("cleanup: could not restore blind_count");
    const removed = await api(adminToken, "DELETE", `/api/staff/${cashierId}`);
    if (removed.status !== 200 && removed.status !== 204) {
      console.error(`cleanup: could not deactivate the temporary cashier: HTTP ${removed.status}`);
    }
  }

  console.log("shift blind smoke: OK");
}

main().catch((err) => {
  console.error("shift blind smoke failed:", err.message);
  process.exit(1);
});
