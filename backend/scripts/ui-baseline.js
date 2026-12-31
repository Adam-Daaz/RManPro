"use strict";

/* global document, localStorage */

// UI baseline for the refresh plan.
// 1. Screenshots every screen at 1366x768 and 390x844, in Arabic and English,
//    in the light and dark themes.
// 2. Counts the clicks in three daily journeys:
//    a. order 3 items for a table and send them to the kitchen;
//    b. pay that order;
//    c. move that order to Ready on the kitchen screen.
//
// Usage: BASE_URL=http://localhost:3000 UI_OUT_DIR=/tmp/ui-baseline npm run ui:baseline
// It signs in with the seeded demo admin unless CHECK_PHONE/CHECK_PASSWORD say otherwise.

const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const OUT_DIR = path.resolve(process.env.UI_OUT_DIR || path.join(process.cwd(), "..", "ui-baseline"));
const PHONE = process.env.CHECK_PHONE || "0501111111";
const PASSWORD = process.env.CHECK_PASSWORD || "Admin@1234";
const LABEL = process.env.UI_LABEL || "baseline";

const SIZES = [
  { name: "desktop", width: 1366, height: 768 },
  { name: "mobile", width: 390, height: 844 },
];
const LANGS = ["ar", "en"];
const THEMES = ["light", "dark"];

const SCREEN_PAGES = [
  ["dashboard", "/dashboard.html"],
  ["pos", "/pos.html"],
  ["shifts", "/shifts.html"],
  ["reservations", "/reservations.html"],
  ["tables-qr", "/tables-qr.html"],
  ["kds", "/kds.html"],
  ["driver", "/driver.html"],
  ["menu-admin", "/menu-admin.html"],
  ["settings-operations", "/settings-operations.html"],
  ["promotions", "/promotions.html"],
  ["materials", "/materials.html"],
  ["inventory", "/inventory.html"],
  ["recipes", "/recipes.html"],
  ["customers", "/customers.html"],
  ["orders", "/orders.html"],
  ["audit", "/audit.html"],
  ["zatca", "/zatca.html"],
  ["smtp-setup", "/smtp-setup.html"],
  ["demo", "/demo.html"],
  ["print-a4", "/print-a4.html"],
  ["api-docs", "/api-docs.html"],
  ["ui-kit", "/ui-kit.html"],
];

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

async function login() {
  const res = await api(null, "POST", "/api/auth/login", { phone: PHONE, password: PASSWORD });
  if (res.status !== 200 || !res.data || !res.data.access_token) {
    throw new Error(`login failed: HTTP ${res.status} ${JSON.stringify(res.data)}`);
  }
  return res.data.access_token;
}

async function prepareData(token) {
  const warnings = [];

  const current = await api(token, "GET", "/api/shifts/current");
  let shift = current.data && current.data.shift;
  if (!shift) {
    const opened = await api(token, "POST", "/api/shifts/open", { opening_cash: 0 });
    if (opened.status === 201 || opened.status === 200) shift = opened.data.shift;
    else warnings.push(`open shift failed: HTTP ${opened.status}`);
  }

  const tablesRes = await api(token, "GET", "/api/tables");
  const tables = tablesRes.data && (Array.isArray(tablesRes.data) ? tablesRes.data : tablesRes.data.tables);
  const table = (tables || []).find((t) => t.status === "free") || (tables || [])[0] || null;

  return { shift, table, warnings };
}

async function captureScreens(browser, token, tableId) {
  const report = { total: 0, failed: [] };
  for (const theme of THEMES) {
    for (const language of LANGS) {
      for (const size of SIZES) {
        const dir = path.join(OUT_DIR, theme, language, size.name);
        fs.mkdirSync(dir, { recursive: true });

        const authContext = await browser.newContext({ viewport: { width: size.width, height: size.height } });
        await authContext.addInitScript(
          ({ token, language, theme }) => {
            localStorage.setItem("access_token", token);
            localStorage.setItem("rman-lang", language);
            localStorage.setItem("rman-theme", theme);
          },
          { token, language, theme }
        );

        const pages = SCREEN_PAGES.slice();
        if (tableId) pages.push(["self-order", `/self-order.html?table=${tableId}`]);

        for (const [name, url] of pages) {
          report.total += 1;
          const page = await authContext.newPage();
          try {
            const res = await page.goto(BASE + url, { waitUntil: "load", timeout: 30000 });
            if (res && res.status() >= 400) throw new Error(`HTTP ${res.status()}`);
            await page.waitForTimeout(name === "kds" || name === "dashboard" ? 1200 : 700);
            await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
          } catch (err) {
            report.failed.push({ theme, language, size: size.name, name, url, error: err.message.split("\n")[0] });
          } finally {
            await page.close();
          }
        }
        await authContext.close();

        // Login is public: capture it in a context with no session token.
        report.total += 1;
        const publicContext = await browser.newContext({ viewport: { width: size.width, height: size.height } });
        await publicContext.addInitScript(
          ({ language, theme }) => {
            localStorage.setItem("rman-lang", language);
            localStorage.setItem("rman-theme", theme);
          },
          { language, theme }
        );
        const loginPage = await publicContext.newPage();
        try {
          const res = await loginPage.goto(BASE + "/login.html", { waitUntil: "load", timeout: 30000 });
          if (res && res.status() >= 400) throw new Error(`HTTP ${res.status()}`);
          await loginPage.waitForTimeout(500);
          await loginPage.screenshot({ path: path.join(dir, "login.png"), fullPage: true });
        } catch (err) {
          report.failed.push({
            theme,
            language,
            size: size.name,
            name: "login",
            url: "/login.html",
            error: err.message.split("\n")[0],
          });
        } finally {
          await loginPage.close();
          await publicContext.close();
        }
      }
    }
  }
  return report;
}

async function runJourneys(browser, token) {
  const journeys = {
    orderThreeItems: { clicks: 0, steps: [], ok: false, orderId: null },
    payOrder: { clicks: 0, steps: [], ok: false },
    prepareKitchen: { clicks: 0, steps: [], ok: false, finalStatus: null },
  };
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  await context.addInitScript(
    ({ token }) => {
      localStorage.setItem("access_token", token);
      localStorage.setItem("rman-lang", "ar");
      localStorage.setItem("rman-theme", "dark");
    },
    { token }
  );
  const page = await context.newPage();
  const step = (journey, label) => {
    journey.steps.push(label);
    journey.clicks += 1;
  };

  try {
    // Journey 1: table + 3 items + send to kitchen.
    const j1 = journeys.orderThreeItems;
    await page.goto(BASE + "/pos.html", { waitUntil: "load", timeout: 30000 });
    await page.waitForSelector("#tableList .table-btn", { timeout: 15000 });

    const branchOptions = await page.locator("#branchSelect option").count();
    if (branchOptions > 1) {
      await page.selectOption("#branchSelect", { index: 1 });
      step(j1, "select branch");
      await page.waitForTimeout(400);
    }

    const freeTable = page.locator("#tableList .table-btn.free").first();
    if ((await freeTable.count()) === 0) throw new Error("no free table in POS");
    await freeTable.click();
    step(j1, "select table");

    await page.waitForSelector("#menuSection .menu-item:not(.sold-out)", { timeout: 15000 });
    const items = page.locator("#menuSection .menu-item:not(.sold-out)");
    const itemCount = await items.count();
    if (itemCount < 3) throw new Error(`only ${itemCount} available menu items`);
    for (let i = 0; i < 3; i += 1) {
      await items.nth(i).click();
      step(j1, `add item ${i + 1}`);
      await page.waitForTimeout(150);
    }

    const orderResponse = page.waitForResponse(
      (res) => res.url().endsWith("/api/orders") && res.request().method() === "POST",
      { timeout: 15000 }
    );
    await page.click("#addOrderBtn");
    step(j1, "send to kitchen");
    const created = await orderResponse;
    const createdBody = await created.json().catch(() => ({}));
    const orderId = createdBody && createdBody.order && createdBody.order.id;
    if (created.status() >= 400 || !orderId) {
      throw new Error(`order create failed: HTTP ${created.status()} ${JSON.stringify(createdBody)}`);
    }
    j1.orderId = orderId;
    await page.waitForTimeout(600);
    j1.ok = true;

    // Journey 2: pay that same order.
    const j2 = journeys.payOrder;
    await page.waitForSelector("#payBtn:not([disabled])", { timeout: 15000 });
    const payResponse = page.waitForResponse(
      (res) => res.url().includes("/payments") && res.request().method() === "POST",
      { timeout: 15000 }
    );
    await page.click("#payBtn");
    step(j2, "pay order");
    const paid = await payResponse;
    if (paid.status() >= 400) {
      const paidBody = await paid.json().catch(() => ({}));
      throw new Error(`payment failed: HTTP ${paid.status()} ${JSON.stringify(paidBody)}`);
    }
    await page.waitForTimeout(700);
    j2.ok = true;

    // Journey 3: prepare the order on the kitchen screen.
    const j3 = journeys.prepareKitchen;
    await page.goto(BASE + "/kds.html", { waitUntil: "load", timeout: 30000 });
    await page.waitForSelector(".order-card", { timeout: 15000 });
    const cardSel = `.order-card[data-order-id="${orderId}"]`;
    if ((await page.locator(cardSel).count()) === 0) {
      throw new Error(`order ${orderId} not shown on KDS`);
    }
    const labels = ["تأكيد الطلب", "بدء التحضير", "جاهز", "تم التقديم"];
    for (let i = 0; i < 5; i += 1) {
      const cls = (await page.locator(cardSel).getAttribute("class")) || "";
      if (cls.split(/\s+/).includes("ready")) break;
      const clicked = await page.evaluate(
        ({ selector, wanted }) => {
          const card = document.querySelector(selector);
          if (!card) return null;
          const btn = Array.from(card.children).find(
            (node) =>
              node.tagName === "BUTTON" &&
              !node.disabled &&
              wanted.includes((node.textContent || "").trim())
          );
          if (!btn) return null;
          const text = btn.textContent.trim();
          btn.click();
          return text;
        },
        { selector: cardSel, wanted: labels }
      );
      if (!clicked) break;
      step(j3, clicked);
      await page.waitForTimeout(700);
    }
    const finalClass = (await page.locator(cardSel).getAttribute("class")) || "";
    j3.finalStatus = (finalClass.split(/\s+/)[0] || "").replace("order-card", "").trim() || finalClass;
    j3.ok = finalClass.split(/\s+/).includes("ready");
  } catch (err) {
    // Keep the first unfinished journey with its error, and keep its clicks.
    const current = !journeys.orderThreeItems.ok
      ? journeys.orderThreeItems
      : !journeys.payOrder.ok
        ? journeys.payOrder
        : journeys.prepareKitchen;
    current.error = err.message.split("\n")[0];
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
  }
  return journeys;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const token = await login();
  const prepared = await prepareData(token);
  const browser = await chromium.launch();
  let screenshots;
  let journeys;
  try {
    screenshots = await captureScreens(browser, token, prepared.table && prepared.table.id);
    journeys = await runJourneys(browser, token);
  } finally {
    await browser.close();
  }
  const report = {
    label: LABEL,
    base: BASE,
    generatedAt: new Date().toISOString(),
    setupWarnings: prepared.warnings,
    screenshots,
    journeys,
  };
  const reportPath = path.join(OUT_DIR, "baseline.json");
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ label: LABEL, screenshots: screenshots.total, failed: screenshots.failed.length, report: reportPath }));
  for (const [name, journey] of Object.entries(journeys)) {
    console.log(`${name}: clicks=${journey.clicks} ok=${journey.ok}${journey.error ? ` error=${journey.error}` : ""}`);
  }
  if (screenshots.failed.length) {
    console.log(`screenshot failures: ${screenshots.failed.length}`);
  }
}

main().catch((err) => {
  console.error("ui-baseline failed:", err.message);
  process.exitCode = 1;
});
