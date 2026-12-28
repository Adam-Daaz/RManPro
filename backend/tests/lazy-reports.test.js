"use strict";

/**
 * Heavy dashboard reports load only when their box comes near the screen.
 * Changing the period reloads what was already loaded and does not touch the
 * sections that never appeared. A failed section shows a retry button.
 */

const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function loadDashboardPage(fetchImpl) {
  const html = read("frontend/dashboard.html").replace(/<script[\s\S]*?<\/script>/g, "");
  const dom = new JSDOM(html, { url: "http://localhost/dashboard.html", runScripts: "outside-only" });
  const window = dom.window;
  window.localStorage.setItem("access_token", "test-token");
  window.localStorage.setItem("rman-lang", "en");
  window.localStorage.setItem("user", JSON.stringify({ id: "u1", role: "cashier", name: "Tester" }));
  window.fetch = jest.fn(fetchImpl);
  window.WebSocket = class {
    constructor() {
      this.onmessage = null;
      this.onclose = null;
    }
    close() {}
  };
  window.setInterval = () => 0;
  window.clearInterval = () => {};
  const observers = [];
  window.IntersectionObserver = class {
    constructor(callback) {
      this.callback = callback;
      this.elements = [];
      observers.push(this);
    }
    observe(el) {
      this.elements.push(el);
    }
    unobserve(el) {
      this.elements = this.elements.filter((item) => item !== el);
    }
  };
  window.eval(read("frontend/js/i18n.js"));
  window.eval(read("frontend/js/dashboard.js"));
  await flush();
  await flush();
  return { window, observers, fetchMock: window.fetch };
}

function jsonResponse(body) {
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
}

describe("dashboard lazy report sections", () => {
  it("loads only the KPI strip on open and other reports when they appear", async () => {
    const urls = [];
    const { window, observers } = await loadDashboardPage((url) => {
      urls.push(String(url));
      return jsonResponse({ metrics: {}, low_stock_alerts: [], shifts: [], recent_orders: [] });
    });

    const reportUrls = () => urls.filter((u) => u.startsWith("/api/reports/"));
    expect(reportUrls().some((u) => u.startsWith("/api/reports/kpis"))).toBe(true);
    expect(reportUrls().some((u) => u.startsWith("/api/reports/top-items"))).toBe(false);
    expect(reportUrls().some((u) => u.startsWith("/api/reports/sales"))).toBe(false);

    expect(observers.length).toBe(1);
    const observer = observers[0];
    expect(observer.elements.length).toBeGreaterThan(5);

    // The top-items box comes into view.
    const topBox = window.document.getElementById("topItemsList");
    expect(observer.elements).toContain(topBox);
    observer.callback([{ isIntersecting: true, target: topBox }]);
    await flush();
    await flush();

    expect(reportUrls().some((u) => u.startsWith("/api/reports/top-items"))).toBe(true);
    expect(reportUrls().some((u) => u.startsWith("/api/reports/payment-breakdown"))).toBe(false);
    expect(observer.elements).not.toContain(topBox);
  });

  it("reloads only the sections already loaded when the period changes", async () => {
    const urls = [];
    const { window, observers } = await loadDashboardPage((url) => {
      urls.push(String(url));
      return jsonResponse({});
    });
    const observer = observers[0];
    const salesBox = window.document.getElementById("salesList");
    observer.callback([{ isIntersecting: true, target: salesBox }]);
    await flush();
    await flush();
    const before = urls.filter((u) => u.startsWith("/api/reports/sales")).length;
    expect(before).toBe(1);

    urls.length = 0;
    const period = window.document.getElementById("reportPeriod");
    period.value = "week";
    period.dispatchEvent(new window.Event("change"));
    await flush();
    await flush();
    await flush();

    const reportUrls = urls.filter((u) => u.startsWith("/api/reports/"));
    expect(reportUrls.some((u) => u.startsWith("/api/reports/kpis"))).toBe(true);
    expect(reportUrls.some((u) => u.startsWith("/api/reports/sales"))).toBe(true);
    expect(reportUrls.some((u) => u.startsWith("/api/reports/top-items"))).toBe(false);
    expect(reportUrls.some((u) => u.startsWith("/api/reports/ledger"))).toBe(false);
  });

  it("shows a retry button when a section fails and retries on click", async () => {
    let failTop = true;
    const urls = [];
    const { window, observers } = await loadDashboardPage((url) => {
      const text = String(url);
      urls.push(text);
      if (text.startsWith("/api/reports/top-items") && failTop) {
        return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) });
      }
      return jsonResponse({ items: [{ name: "Tea", qty_sold: 2, revenue: 10 }] });
    });
    const observer = observers[0];
    const topBox = window.document.getElementById("topItemsList");
    observer.callback([{ isIntersecting: true, target: topBox }]);
    await flush();
    await flush();

    const retry = topBox.querySelector("[data-retry-section]");
    expect(retry).not.toBeNull();
    expect(retry.getAttribute("data-retry-section")).toBe("topItems");

    failTop = false;
    urls.length = 0;
    retry.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    await flush();
    await flush();
    expect(urls.some((u) => u.startsWith("/api/reports/top-items"))).toBe(true);
    expect(topBox.querySelector("[data-retry-section]")).toBeNull();
  });
});
