"use strict";

/* global document, window, getComputedStyle, localStorage */

// Full browser smoke test for the cashier path, the menu and the language menu.
//
// Real regressions reached the owner although unit tests were green: the menu
// on POS/table-QR was styled differently and scrolled sideways, the language
// menu changed the language on opening it. This script repeats those flows in
// a real browser and fails with exit code 1 on the first broken step.
//
// Usage: BASE_URL=http://localhost:3000 node scripts/e2e-smoke.js
// Signs in with the seeded demo admin unless CHECK_PHONE/CHECK_PASSWORD say so.

const { chromium } = require("playwright");

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const PHONE = process.env.CHECK_PHONE || "0501111111";
const PASSWORD = process.env.CHECK_PASSWORD || "Admin@1234";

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

async function loginToken() {
  const res = await api(null, "POST", "/api/auth/login", { phone: PHONE, password: PASSWORD });
  if (res.status !== 200 || !res.data || !res.data.access_token) {
    fail(`login failed: HTTP ${res.status}`);
  }
  return res.data.access_token;
}

async function prepareShift(token) {
  const current = await api(token, "GET", "/api/shifts/current");
  if (current.data && current.data.shift) return;
  const opened = await api(token, "POST", "/api/shifts/open", { opening_cash: 0 });
  if (opened.status !== 200 && opened.status !== 201) {
    fail(`could not open a shift: HTTP ${opened.status}`);
  }
}

async function prepareTable(token) {
  const res = await api(token, "GET", "/api/tables");
  const tables = res.data && (Array.isArray(res.data) ? res.data : res.data.tables);
  const free = (tables || []).find((t) => t.status === "free");
  if (free) return free;
  fail("no free table for the cashier flow (close an open table or reset the demo data)");
}

async function checkLoginLanguage(browser) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await context.newPage();
  try {
    await page.goto(BASE + "/login.html", { waitUntil: "load", timeout: 30000 });
    await page.waitForSelector("#langToggle .lang-picker-btn", { timeout: 10000 });
    const before = await page.evaluate(() => document.documentElement.lang);
    if (before !== "ar") fail(`login default language is ${before}, expected ar`);

    await page.click("#langToggle .lang-picker-btn");
    await page.waitForTimeout(200);
    const afterOpen = await page.evaluate(() => document.documentElement.lang);
    if (afterOpen !== "ar") fail("opening the language menu changed the language");

    await page.click('#langToggle [data-lang-option="en"]');
    await page.waitForFunction(() => document.documentElement.lang === "en", null, { timeout: 5000 });
    const dir = await page.evaluate(() => document.documentElement.dir);
    if (dir !== "ltr") fail(`English direction is ${dir}, expected ltr`);

    await page.click("#langToggle .lang-picker-btn");
    await page.click('#langToggle [data-lang-option="ar"]');
    await page.waitForFunction(() => document.documentElement.lang === "ar", null, { timeout: 5000 });
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
  }
}

async function checkLoginForm(browser) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await context.newPage();
  try {
    await page.goto(BASE + "/login.html", { waitUntil: "load", timeout: 30000 });
    await page.fill("#phone", PHONE);
    await page.fill("#password", PASSWORD);
    await Promise.all([
      page.waitForURL((url) => !url.pathname.endsWith("/login.html"), { timeout: 15000 }),
      page.click('#loginForm button[type="submit"]'),
    ]);
    const token = await page.evaluate(() => localStorage.getItem("access_token"));
    if (!token) fail("login via the form left no access token");
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
  }
}

async function menuMetrics(page) {
  return page.evaluate(() => {
    const nav = document.querySelector(".rman-nav");
    const links = document.querySelector(".rman-nav-links");
    const groups = Array.from(document.querySelectorAll(".rman-nav-group"));
    const toggle = document.querySelector(".rman-menu-toggle");
    const css = (el) => (el ? getComputedStyle(el) : null);
    return {
      hasSidebar: document.documentElement.classList.contains("rman-has-sidebar"),
      navWidth: nav ? Math.round(nav.getBoundingClientRect().width) : 0,
      navPosition: css(nav) ? css(nav).position : "",
      linksWidth: links ? Math.round(links.getBoundingClientRect().width) : 0,
      linksDisplay: css(links) ? css(links).display : "",
      navOverflowX: css(nav) ? css(nav).overflowX : "",
      linksScrollWidth: links ? Math.round(links.scrollWidth) : 0,
      linksClientWidth: links ? Math.round(links.clientWidth) : 0,
      linksAlign: css(links) ? css(links).alignItems : "",
      groupWidths: groups.map((g) => Math.round(g.getBoundingClientRect().width)),
      toggleVisible: toggle ? css(toggle).display !== "none" && toggle.getBoundingClientRect().width > 0 : false,
      navOpen: nav ? nav.classList.contains("is-open") : false,
      viewport: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      linkCount: document.querySelectorAll(".rman-nav-links a").length,
    };
  });
}

async function checkDesktopMenu(browser, token, path) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  await context.addInitScript(
    ({ token }) => {
      localStorage.setItem("access_token", token);
      localStorage.setItem("rman-lang", "ar");
    },
    { token }
  );
  const page = await context.newPage();
  try {
    await page.goto(BASE + path, { waitUntil: "load", timeout: 30000 });
    await page.waitForSelector(".rman-nav .rman-nav-links a", { timeout: 15000 });
    const m = await menuMetrics(page);
    if (!m.hasSidebar) fail(`${path}: missing rman-has-sidebar`);
    if (m.navPosition !== "fixed") fail(`${path}: sidebar is ${m.navPosition}, expected fixed`);
    if (m.navWidth < 200) fail(`${path}: sidebar width ${m.navWidth} too small`);
    if (m.linksAlign !== "stretch") fail(`${path}: menu links align=${m.linksAlign}, expected stretch`);
    if (m.linksScrollWidth > m.linksClientWidth + 1) {
      fail(`${path}: menu links scroll sideways (${m.linksScrollWidth} > ${m.linksClientWidth})`);
    }
    if (m.linkCount < 5) fail(`${path}: only ${m.linkCount} menu links`);
    for (const w of m.groupWidths) {
      if (Math.abs(w - m.linksWidth) > 2) fail(`${path}: group width ${w} differs from links ${m.linksWidth}`);
    }
    if (m.docScrollWidth > m.viewport + 1) {
      fail(`${path}: desktop page scrolls sideways (${m.docScrollWidth} > ${m.viewport})`);
    }
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
  }
}

async function checkMobileMenu(browser, token, path) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(
    ({ token }) => {
      localStorage.setItem("access_token", token);
      localStorage.setItem("rman-lang", "ar");
    },
    { token }
  );
  const page = await context.newPage();
  try {
    await page.goto(BASE + path, { waitUntil: "load", timeout: 30000 });
    await page.waitForSelector(".rman-nav .rman-menu-toggle", { timeout: 15000 });
    const closed = await menuMetrics(page);
    if (!closed.toggleVisible) fail(`${path}: menu button is not visible on a phone`);
    const jsErrors = [];
    page.on("pageerror", (err) => jsErrors.push(String(err && err.message ? err.message : err)));
    page.on("console", (msg) => {
      if (msg.type() === "error") jsErrors.push(msg.text());
    });
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.click(".rman-nav .rman-menu-toggle", { force: true });
    await page.waitForFunction(
      () => document.querySelector(".rman-nav")?.classList.contains("is-open") === true,
      null,
      { timeout: 5000 }
    ).catch(() => {});
    const open = await menuMetrics(page);
    if (!open.navOpen && jsErrors.length) {
      console.error("pos mobile menu jsErrors:", jsErrors.slice(0, 5));
    }
    if (!open.navOpen) fail(`${path}: menu drawer did not open${jsErrors.length ? " (jsErrors: " + jsErrors.slice(0, 3).join("; ") + ")" : ""}`);
    if (open.linksWidth < 200) fail(`${path}: drawer links width ${open.linksWidth} too small`);
    if (open.linksAlign !== "stretch") fail(`${path}: drawer links align=${open.linksAlign}`);
    for (const w of open.groupWidths) {
      if (Math.abs(w - open.linksWidth) > 2) fail(`${path}: drawer group ${w} differs from links ${open.linksWidth}`);
    }
    if (open.docScrollWidth > open.viewport + 1) {
      fail(`${path}: phone page scrolls sideways (${open.docScrollWidth} > ${open.viewport})`);
    }
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
  }
}

async function checkCashierFlow(browser, token, tableId) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  await context.addInitScript(
    ({ token }) => {
      localStorage.setItem("access_token", token);
      localStorage.setItem("rman-lang", "ar");
    },
    { token }
  );
  const pos = await context.newPage();
  try {
    await pos.goto(BASE + "/pos.html", { waitUntil: "load", timeout: 30000 });
    await pos.waitForSelector("#tableList .table-btn", { timeout: 20000 });

    // Keep the first branch: the table list and KDS both default to it.
    const tableBtn = pos.locator(`#tableList .table-btn[data-table-id="${tableId}"]`);
    if ((await tableBtn.count()) > 0) await tableBtn.first().click();
    else await pos.locator("#tableList .table-btn.free").first().click();

    await pos.waitForSelector("#menuSection .menu-item:not(.sold-out)", { timeout: 20000 });
    await pos.locator("#menuSection .menu-item:not(.sold-out)").first().click();
    await pos.waitForTimeout(200);

    const orderResponse = pos.waitForResponse(
      (res) => res.url().endsWith("/api/orders") && res.request().method() === "POST",
      { timeout: 15000 }
    );
    await pos.click("#addOrderBtn");
    const created = await orderResponse;
    const createdBody = await created.json().catch(() => ({}));
    const orderId = createdBody && createdBody.order && createdBody.order.id;
    if (created.status() >= 400 || !orderId) {
      fail(`order create failed: HTTP ${created.status()} ${JSON.stringify(createdBody)}`);
    }

    // The order must show on the kitchen screen before payment.
    const kds = await context.newPage();
    try {
      await kds.goto(BASE + "/kds.html", { waitUntil: "load", timeout: 30000 });
      await kds.waitForSelector(`.order-card[data-order-id="${orderId}"]`, { timeout: 20000 });
    } finally {
      await kds.close().catch(() => {});
    }

    await pos.waitForSelector("#payBtn:not([disabled])", { timeout: 20000 });
    const payResponse = pos.waitForResponse(
      (res) => res.url().includes("/payments") && res.request().method() === "POST",
      { timeout: 15000 }
    );
    await pos.click("#payBtn");
    const paid = await payResponse;
    if (paid.status() >= 400) {
      const paidBody = await paid.json().catch(() => ({}));
      fail(`payment failed: HTTP ${paid.status()} ${JSON.stringify(paidBody)}`);
    }
    await pos.waitForFunction(
      () => {
        const box = document.getElementById("receiptActions");
        return box && !box.hidden && box.style.display !== "none";
      },
      null,
      { timeout: 15000 }
    );
  } finally {
    await pos.close().catch(() => {});
    await context.close().catch(() => {});
  }
}

async function main() {
  const token = await loginToken();
  await prepareShift(token);
  const table = await prepareTable(token);

  const browser = await chromium.launch();
  const steps = [];
  const run = async (name, fn) => {
    await fn();
    steps.push(name);
    console.log(`ok - ${name}`);
  };
  try {
    await run("login form", () => checkLoginForm(browser));
    await run("language menu", () => checkLoginLanguage(browser));
    await run("desktop menu /pos.html", () => checkDesktopMenu(browser, token, "/pos.html"));
    await run("desktop menu /tables-qr.html", () => checkDesktopMenu(browser, token, "/tables-qr.html"));
    await run("desktop menu /kds.html", () => checkDesktopMenu(browser, token, "/kds.html"));
    await run("phone menu /pos.html", () => checkMobileMenu(browser, token, "/pos.html"));
    await run("phone menu /tables-qr.html", () => checkMobileMenu(browser, token, "/tables-qr.html"));
    await run("cashier flow", () => checkCashierFlow(browser, token, table.id));
  } finally {
    await browser.close();
  }
  console.log(`e2e smoke passed (${steps.length} steps)`);
}

main().catch((err) => {
  console.error("e2e smoke failed:", err.message);
  process.exitCode = 1;
});
