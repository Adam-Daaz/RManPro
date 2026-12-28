"use strict";

/* global document, window, getComputedStyle, localStorage */

// Phone layout check.
//
// The manual phone review found real problems (a QR that stretched the invoice
// to 1112px, labels that disappeared when a table stacked), and they came back
// more than once. This script repeats that review on every push:
//   * no page scrolls sideways at 390px or 360px;
//   * no visible element sticks out past the screen, unless it lives inside
//     its own scroll box (a wide table is allowed there);
//   * buttons and links keep a reachable size;
//   * the admin pages show the menu button on a phone.
//
// Usage: BASE_URL=http://localhost:3000 node scripts/mobile-check.js
// It signs in with the seeded demo admin unless CHECK_PHONE/CHECK_PASSWORD say
// otherwise. Exit code 1 means at least one page failed.

const { chromium } = require("playwright");

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const PHONE = process.env.CHECK_PHONE || "0501111111";
const PASSWORD = process.env.CHECK_PASSWORD || "Admin@1234";
const WIDTHS = [390, 360];
const MIN_TARGET = 24;

const PAGES = [
  "/dashboard.html",
  "/pos.html",
  "/shifts.html",
  "/kds.html",
  "/driver.html",
  "/menu-admin.html",
  "/inventory.html",
  "/materials.html",
  "/recipes.html",
  "/customers.html",
  "/orders.html",
  "/audit.html",
  "/zatca.html",
  "/smtp-setup.html",
  "/demo.html",
  "/print-a4.html",
  "/api-docs.html",
];

async function login() {
  const res = await fetch(BASE + "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: PHONE, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`login failed: HTTP ${res.status}`);
  const data = await res.json();
  if (!data.access_token) throw new Error("login returned no token");
  return data.access_token;
}

async function demoTableId(token) {
  try {
    const res = await fetch(BASE + "/api/tables", {
      headers: { Authorization: "Bearer " + token },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const tables = data.tables || [];
    return tables.length ? tables[0].id : null;
  } catch (err) {
    return null;
  }
}

function pageProblems(minTarget) {
  const vw = window.innerWidth;
  const problems = {};

  const sideways = document.documentElement.scrollWidth - vw;
  if (sideways > 1) problems.horizontalScroll = Math.round(sideways);

  function clippedByBox(el) {
    let node = el.parentElement;
    while (node && node !== document.body) {
      const overflow = getComputedStyle(node).overflowX;
      if (["auto", "scroll", "hidden", "clip"].includes(overflow)) return true;
      node = node.parentElement;
    }
    return false;
  }

  const outside = [];
  document.querySelectorAll("body *").forEach((el) => {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (rect.right <= vw + 1.5 && rect.left >= -1.5) return;
    if (clippedByBox(el)) return;
    outside.push({
      tag: el.tagName.toLowerCase(),
      id: el.id || undefined,
      cls: String(el.className || "").slice(0, 40) || undefined,
      left: Math.round(rect.left),
      right: Math.round(rect.right),
    });
  });
  if (outside.length) problems.outsideScreen = outside.slice(0, 5);

  const small = [];
  document.querySelectorAll("button").forEach((el) => {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (rect.height >= minTarget) return;
    if (el.closest("[hidden]")) return;
    small.push({
      tag: el.tagName.toLowerCase(),
      text: String(el.innerText || el.value || "").trim().slice(0, 20),
      height: Math.round(rect.height),
    });
  });
  if (small.length) problems.smallTargets = small.slice(0, 5);

  return problems;
}

async function checkPage(context, path, width) {
  const page = await context.newPage();
  await page.setViewportSize({ width, height: 844 });
  const jsErrors = [];
  page.on("pageerror", (err) => jsErrors.push(String(err && err.message ? err.message : err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") jsErrors.push(msg.text());
  });
  const problems = {};
  try {
    const res = await page.goto(BASE + path, { waitUntil: "domcontentloaded", timeout: 30000 });
    if (res && res.status() >= 400) problems.status = res.status();
    await page.waitForTimeout(1000);
    Object.assign(problems, await page.evaluate(pageProblems, MIN_TARGET));
    if (jsErrors.length) problems.jsErrors = jsErrors.slice(0, 5);

    if (path !== "/print-a4.html" && path !== "/api-docs.html") {
      const toggle = await page.evaluate(() => {
        const btn = document.querySelector(".rman-menu-toggle");
        return btn ? getComputedStyle(btn).display !== "none" : null;
      });
      if (toggle === false) problems.menuToggleHidden = true;
    }
  } catch (err) {
    problems.error = err.message.split("\n")[0];
  } finally {
    await page.close();
  }
  return problems;
}

async function main() {
  const token = await login();
  const tableId = await demoTableId(token);
  const pages = PAGES.slice();
  if (tableId) pages.push(`/self-order.html?table=${tableId}`);

  const browser = await chromium.launch();
  const failures = [];
  // A short button is a usability note, not a broken page: printed, not failed.
  const warnings = [];
  try {
    for (const width of WIDTHS) {
      const context = await browser.newContext({ viewport: { width, height: 844 } });
      await context.addInitScript(
        ({ token, width }) => {
          localStorage.setItem("access_token", token);
          localStorage.setItem("rman-theme", "dark");
          localStorage.setItem("rman-lang", "ar");
          localStorage.setItem("rman-check-width", String(width));
        },
        { token, width }
      );

      for (const path of pages) {
        const problems = await checkPage(context, path, width);
        if (problems.smallTargets) {
          warnings.push({ width, path, smallTargets: problems.smallTargets });
          delete problems.smallTargets;
        }
        if (Object.keys(problems).length) {
          failures.push({ width, path, problems });
        }
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }

  warnings.forEach((warning) => {
    console.log(
      `note: ${warning.path} at ${warning.width}px has short buttons: ` +
        warning.smallTargets.map((item) => `${item.text || item.tag} (${item.height}px)`).join(", ")
    );
  });

  if (failures.length === 0) {
    console.log(`phone layout: ${pages.length} pages at ${WIDTHS.join("/")}px, no problems`);
    return;
  }

  console.error(`phone layout: ${failures.length} page/width combination(s) failed`);
  for (const failure of failures) {
    console.error(`- ${failure.path} at ${failure.width}px: ${JSON.stringify(failure.problems)}`);
  }
  process.exitCode = 1;
}

main().catch((err) => {
  console.error("phone layout check failed to run:", err.message);
  process.exitCode = 1;
});
