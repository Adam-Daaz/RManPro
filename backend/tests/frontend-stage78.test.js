"use strict";

/**
 * Browser-level checks for the Stage 7 and 8 screens in jsdom:
 *   * audit log filters, local-time display, CSV export and 429 message;
 *   * dashboard SLA report table and empty state;
 *   * inventory purchase suggestions table and draft order button;
 *   * orders print recovery list, retry and recover-all.
 * The network is the only mock; real page HTML and scripts run.
 */

const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..", "..");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");
const flush = () => new Promise((resolve) => setImmediate(resolve));
async function flushAll(times = 6) {
  for (let i = 0; i < times; i += 1) await flush();
}

function signedToken(payload) {
  const enc = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${enc({ alg: "none", typ: "JWT" })}.${enc(payload)}.sig`;
}

const ok = (data, status = 200) =>
  Promise.resolve({
    ok: status < 400,
    status,
    headers: { get: () => null },
    json: () => Promise.resolve(data),
  });

const fail = (status, data, headers = {}) =>
  Promise.resolve({
    ok: false,
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] ?? null },
    json: () => Promise.resolve(data),
  });

function makeWindow(html, url) {
  const dom = new JSDOM(html, { url, runScripts: "outside-only" });
  const { window } = dom;
  window.setInterval = () => 0;
  window.addEventListener("error", () => {});
  window.localStorage.setItem("access_token", signedToken({ sub: "u1", role: "admin", exp: 4102444800 }));
  window.localStorage.setItem("user", JSON.stringify({ id: "u1", role: "admin", name: "Admin" }));
  window.localStorage.setItem("rman-lang", "en");
  window.confirm = jest.fn(() => true);
  window.alert = jest.fn();
  window.WebSocket = class {
    constructor() {
      this.onmessage = null;
      this.onclose = null;
    }
  };
  window.eval(read("frontend/js/i18n.js"));
  return window;
}

async function loadPage(file, fetchImpl) {
  const window = makeWindow(read(`frontend/${file}`), `http://localhost/${file}`);
  window.fetch = jest.fn(fetchImpl);
  const scripts = Array.from(window.document.querySelectorAll("script[src]"))
    .map((script) => (script.getAttribute("src") || "").split("?")[0])
    .filter((src) => src.startsWith("/js/") && src !== "/js/i18n.js");
  for (const src of scripts) window.eval(read(`frontend${src}`));
  await flushAll();
  return window;
}

function click(window, node) {
  node.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
}

function submit(window, form) {
  form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
}

describe("audit page (Stage 7)", () => {
  const entry = {
    id: "1",
    created_at: "2026-12-16T01:29:20.677Z",
    actor_name: "Admin",
    actor_role: "admin",
    action: "order.status",
    entity_type: "order",
    entity_id: "o1",
    details: { to: "ready" },
  };

  function auditFetch(calls, auditResponse) {
    return (url, init = {}) => {
      const u = String(url);
      calls.push({ url: u, method: (init.method || "GET").toUpperCase(), init });
      if (u === "/api/version") return ok({ version: "0.777.113" });
      if (u.startsWith("/api/audit")) {
        if (u.includes("format=csv")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            headers: { get: () => null },
            blob: () => Promise.resolve({ type: "text/csv" }),
          });
        }
        return auditResponse ? auditResponse(u) : ok({ entries: [entry] });
      }
      return ok({});
    };
  }

  it("filters by search, role and date, and shows the entry in local time", async () => {
    const calls = [];
    const window = await loadPage("audit.html", auditFetch(calls));
    const doc = window.document;

    expect(doc.querySelectorAll("#auditBody tr")).toHaveLength(1);
    const dateText = doc.querySelector("#auditBody tr td").textContent;
    expect(dateText).toBe(window.RManUI.formatDateTime(entry.created_at));
    expect(dateText).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);

    doc.getElementById("filterForm").elements.search.value = "burger";
    doc.getElementById("filterForm").elements.actor_role.value = "admin";
    doc.getElementById("filterForm").elements.from.value = "2026-12-15";
    doc.getElementById("filterForm").elements.to.value = "2026-12-16";
    submit(window, doc.getElementById("filterForm"));
    await flushAll();

    const listCall = calls.filter((call) => call.url.startsWith("/api/audit")).pop();
    const query = new URLSearchParams(listCall.url.split("?")[1]);
    expect(query.get("search")).toBe("burger");
    expect(query.get("actor_role")).toBe("admin");
    expect(query.get("from")).toBe("2026-12-15");
    expect(query.get("to")).toBe("2026-12-16");
    expect(query.get("limit")).toBe("100");
  });

  it("exports the current filters as CSV", async () => {
    const calls = [];
    const window = await loadPage("audit.html", auditFetch(calls));
    const doc = window.document;
    window.URL.createObjectURL = jest.fn(() => "blob:audit");
    window.URL.revokeObjectURL = jest.fn();
    const anchorClick = jest.fn();
    window.HTMLAnchorElement.prototype.click = anchorClick;

    doc.getElementById("filterForm").elements.search.value = "order";
    submit(window, doc.getElementById("filterForm"));
    await flushAll();

    click(window, doc.getElementById("exportBtn"));
    await flushAll();

    const exportCall = calls.find((call) => call.url.includes("format=csv"));
    expect(exportCall).toBeTruthy();
    const query = new URLSearchParams(exportCall.url.split("?")[1]);
    expect(query.get("search")).toBe("order");
    expect(query.get("format")).toBe("csv");
    expect(window.URL.createObjectURL).toHaveBeenCalled();
    expect(anchorClick).toHaveBeenCalled();
  });

  it("shows a clear wait message when the API answers 429", async () => {
    const calls = [];
    const window = await loadPage(
      "audit.html",
      auditFetch(calls, () =>
        fail(429, { error: { code: "rate_limited", message: "too many requests" } }, { "retry-after": "30" })
      )
    );
    const msg = window.document.getElementById("msg");
    expect(msg.textContent).toBe("Too many requests. Try again in 30 seconds.");
    expect(msg.className).toContain("alert-error");
  });
});

describe("dashboard SLA report (Stage 7)", () => {
  function dashboardFetch({ emptySla = false } = {}) {
    const slaEmpty = {
      summary: {
        orders_total: 0,
        targets: { prep_min: 5, serve_min: 3 },
        prep: { avg_seconds: null, median_seconds: null, p90_seconds: null, compliance_pct: null },
        serve: { avg_seconds: null, median_seconds: null, p90_seconds: null, compliance_pct: null },
        total: { avg_seconds: null, median_seconds: null, p90_seconds: null, compliance_pct: null },
      },
      days: [],
    };
    const slaFull = {
      summary: {
        orders_total: 4,
        targets: { prep_min: 5, serve_min: 3 },
        prep: { avg_seconds: 180, median_seconds: 150, p90_seconds: 240, compliance_pct: 80 },
        serve: { avg_seconds: 60, median_seconds: 45, p90_seconds: 90, compliance_pct: 100 },
        total: { avg_seconds: 240, median_seconds: 210, p90_seconds: 300, compliance_pct: 75 },
      },
      days: [
        {
          day: "2026-12-15",
          orders_count: 4,
          avg_prep_seconds: 180,
          avg_serve_seconds: 60,
          avg_total_seconds: 240,
        },
      ],
    };
    return (url) => {
      const u = String(url);
      if (u === "/api/version") return ok({ version: "0.777.113" });
      if (u.startsWith("/api/reports/sla")) return ok(emptySla ? slaEmpty : slaFull);
      if (u.startsWith("/api/dashboard/overview")) {
        return ok({ metrics: {}, low_stock_alerts: [], shifts: [] });
      }
      if (u.startsWith("/api/dashboard/recent-orders")) return ok({ recent_orders: [] });
      if (u.startsWith("/api/monitoring/overview")) return ok({ alerts: [], handled: [] });
      if (u.startsWith("/api/reports/top-items")) return ok({ items: [] });
      if (u.startsWith("/api/reports/payment-breakdown")) return ok({ breakdown: [] });
      if (u.startsWith("/api/reports/sales")) return ok({ series: [] });
      if (u.startsWith("/api/reports/menu-engineering")) return ok({ items: [] });
      if (u.startsWith("/api/reports/by-branch")) return ok({ branches: [] });
      return ok({});
    };
  }

  it("renders the SLA metrics, targets, compliance and day rows", async () => {
    const window = await loadPage("dashboard.html", dashboardFetch());
    await flushAll(10);
    const doc = window.document;
    const text = doc.getElementById("slaSummary").textContent;
    expect(text).toContain("Preparation (confirmed → ready)");
    expect(text).toContain("3.0 min");
    expect(text).toContain("1.0 min");
    expect(text).toContain("4.0 min");
    expect(text).toContain("80.0%");
    expect(text).toContain("8 min");
    expect(text).toContain("2026-12-15");
    const slaUrl = window.fetch.mock.calls
      .map(([url]) => String(url))
      .find((url) => url.startsWith("/api/reports/sla"));
    expect(slaUrl).toContain("period=");
  });

  it("shows the empty message when the period has no orders", async () => {
    const window = await loadPage("dashboard.html", dashboardFetch({ emptySla: true }));
    await flushAll(10);
    expect(window.document.getElementById("slaSummary").textContent).toContain("No orders in this period");
  });
});

describe("inventory purchase suggestions (Stage 8)", () => {
  const suggestions = [
    {
      id: "i1",
      name: "Beef",
      unit: "kg",
      branch_id: "b1",
      branch_name: "Main",
      current_stock: 4,
      avg_daily_usage: 1.5,
      days_remaining: 2.7,
      on_order: 0,
      suggested_qty: 7,
      supplier: "Meat Co",
      priority: "normal",
    },
    {
      id: "i2",
      name: "Chicken",
      unit: "kg",
      branch_id: "b1",
      branch_name: "Main",
      current_stock: 2,
      avg_daily_usage: 2,
      days_remaining: 1,
      on_order: 1,
      suggested_qty: 12,
      supplier: "Poultry Co",
      priority: "high",
    },
  ];

  function inventoryFetch(calls, postResponse) {
    return (url, init = {}) => {
      const u = String(url);
      const method = (init.method || "GET").toUpperCase();
      calls.push({ url: u, method, init });
      if (u === "/api/version") return ok({ version: "0.777.113" });
      if (u.startsWith("/api/inventory/suggestions/order") && method === "POST") {
        return postResponse
          ? postResponse(u)
          : ok({ created: [{ id: "po1", supplier: "Meat Co", item_count: 1 }], skipped: [] }, 201);
      }
      if (u.startsWith("/api/inventory/suggestions")) return ok({ items: suggestions });
      if (u.startsWith("/api/inventory/stock")) return ok({ stock: [] });
      if (u.startsWith("/api/inventory/transactions")) return ok({ transactions: [], total: 0 });
      if (u.startsWith("/api/inventory/counts")) return ok({ counts: [] });
      if (u.startsWith("/api/inventory/purchase-orders")) return ok({ purchase_orders: [] });
      if (u === "/api/branches") return ok({ branches: [{ id: "b1", name: "Main" }] });
      if (u.startsWith("/api/inventory/alerts")) return ok({ alerts: [] });
      if (u.startsWith("/api/inventory/reorder")) return ok({ items: [] });
      if (u.startsWith("/api/inventory/expiring")) return ok({ items: [] });
      if (u.startsWith("/api/inventory/supplier-performance")) return ok({ suppliers: [] });
      if (u.startsWith("/api/inventory/forecast")) return ok({ items: [] });
      if (u.startsWith("/api/inventory")) return ok({ items: [] });
      return ok({});
    };
  }

  it("renders suggestion rows and creates draft orders from the button", async () => {
    const calls = [];
    const window = await loadPage("inventory.html", inventoryFetch(calls));
    await flushAll(10);
    const doc = window.document;

    const rows = doc.querySelectorAll("#suggestionsBody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("Beef");
    expect(rows[0].textContent).toContain("7");
    expect(rows[0].textContent).toContain("Meat Co");
    expect(rows[0].textContent).toContain("Normal");
    expect(rows[1].textContent).toContain("Chicken");
    expect(rows[1].textContent).toContain("12");
    expect(rows[1].textContent).toContain("High");

    const suggestionsCalls = () =>
      calls.filter((call) => call.url === "/api/inventory/suggestions" && call.method === "GET").length;
    const before = suggestionsCalls();

    click(window, doc.getElementById("suggestOrderBtn"));
    await flushAll(10);

    const orderCall = calls.find(
      (call) => call.url === "/api/inventory/suggestions/order" && call.method === "POST"
    );
    expect(orderCall).toBeTruthy();
    expect(doc.getElementById("msg").textContent).toBe("Created 1 draft purchase order(s)");
    expect(suggestionsCalls()).toBe(before + 1);
  });

  it("shows the wait message on a 429 instead of a raw server string", async () => {
    const calls = [];
    const window = await loadPage(
      "inventory.html",
      inventoryFetch(calls, () =>
        fail(429, { error: { code: "rate_limited", message: "too many requests" } }, { ratelimit: "limit=300, remaining=0, reset=45" })
      )
    );
    await flushAll(10);
    click(window, window.document.getElementById("suggestOrderBtn"));
    await flushAll(6);
    expect(window.document.getElementById("msg").textContent).toBe(
      "Too many requests. Try again in 45 seconds."
    );
  });
});

describe("materials purchase plan (Phase 8)", () => {
  const planItems = [
    {
      id: "i1",
      name: "Beef",
      unit: "kg",
      branch_id: "b1",
      branch_name: "Main",
      current_stock: 4,
      avg_daily_usage: 1.5,
      days_remaining: 2.7,
      on_order: 0,
      suggested_qty: 7,
      supplier: "Meat Co",
      estimated_cost: 70,
      priority: "high",
    },
    {
      id: "i2",
      name: "Chicken",
      unit: "kg",
      branch_id: "b1",
      branch_name: "Main",
      current_stock: 2,
      avg_daily_usage: 2,
      days_remaining: 1,
      on_order: 1,
      suggested_qty: 12,
      supplier: "Poultry Co",
      estimated_cost: 96,
      priority: "normal",
    },
  ];

  function materialsFetch(calls) {
    return (url, init = {}) => {
      const u = String(url);
      const method = (init.method || "GET").toUpperCase();
      calls.push({ url: u, method, init });
      if (u === "/api/version") return ok({ version: "0.777.121" });
      if (u === "/api/inventory/suggestions/order" && method === "POST") {
        return ok({ created: [{ id: "po1", supplier: "Meat Co", item_count: 2 }], skipped: [] }, 201);
      }
      if (u.startsWith("/api/inventory/suggestions")) {
        return ok({ cover_days: 7, items: planItems, total_estimated_cost: 166 });
      }
      if (u.startsWith("/api/inventory/materials/kpi")) {
        return ok({ total: 0, active: 0, low_stock: 0, zero_stock: 0, total_value: 0 });
      }
      if (u.startsWith("/api/inventory/categories")) return ok({ categories: [] });
      if (u.startsWith("/api/inventory")) return ok({ items: [] });
      return ok({});
    };
  }

  it("loads suggestions into the plan panel and creates draft orders", async () => {
    const calls = [];
    const window = await loadPage("materials.html", materialsFetch(calls));
    await flushAll(12);
    const doc = window.document;

    const planCall = calls.find((call) => call.url.startsWith("/api/inventory/suggestions?"));
    expect(planCall).toBeTruthy();
    expect(planCall.url).toContain("cover_days=7");

    const rows = doc.querySelectorAll("#planBody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("Beef");
    expect(rows[0].textContent).toContain("7");
    expect(rows[0].textContent).toContain("Meat Co");
    expect(rows[0].textContent).toContain("High");
    expect(rows[1].textContent).toContain("Chicken");
    expect(rows[1].textContent).toContain("Normal");
    expect(doc.getElementById("planTotal").textContent).toContain("166");

    const before = calls.filter((c) => c.url.startsWith("/api/inventory/suggestions?")).length;
    doc.getElementById("planCoverDays").value = "14";
    click(window, doc.getElementById("planRefresh"));
    await flushAll(8);
    const refreshed = calls.filter((c) => c.url.startsWith("/api/inventory/suggestions?"));
    expect(refreshed.length).toBe(before + 1);
    expect(refreshed[refreshed.length - 1].url).toContain("cover_days=14");

    click(window, doc.getElementById("planOrder"));
    await flushAll(10);
    const orderCall = calls.find(
      (call) => call.url === "/api/inventory/suggestions/order" && call.method === "POST"
    );
    expect(orderCall).toBeTruthy();
    expect(JSON.parse(orderCall.init.body).cover_days).toBe(14);
    expect(doc.getElementById("msg").textContent).toBe("Created 1 draft purchase order(s)");
  });

  it("rejects cover days outside 1 to 90 without calling the API", async () => {
    const calls = [];
    const window = await loadPage("materials.html", materialsFetch(calls));
    await flushAll(12);
    const doc = window.document;
    const before = calls.filter((c) => c.url.startsWith("/api/inventory/suggestions?")).length;
    doc.getElementById("planCoverDays").value = "0";
    click(window, doc.getElementById("planRefresh"));
    await flushAll(6);
    expect(calls.filter((c) => c.url.startsWith("/api/inventory/suggestions?")).length).toBe(before);
    expect(doc.getElementById("msg").textContent).toContain("Cover days");
  });
});

describe("materials keyboard and aria polish (Phase 9)", () => {
  const items = [
    {
      id: "m1",
      name: "Beef",
      sku: "B1",
      material_type: "food",
      unit: "kg",
      purchase_unit: "kg",
      pack_size: null,
      purchase_price: 10,
      unit_cost: 10,
      yield_pct: 100,
      status: "active",
      total_stock: 4,
      min_quantity: 2,
      estimated_monthly_usage: 5,
    },
  ];

  function polishFetch(calls) {
    return (url, init = {}) => {
      const u = String(url);
      const method = (init.method || "GET").toUpperCase();
      calls.push({ url: u, method, init });
      if (u === "/api/version") return ok({ version: "0.777.122" });
      if (u.startsWith("/api/inventory/suggestions")) return ok({ items: [], total_estimated_cost: 0 });
      if (u.startsWith("/api/inventory/materials/kpi")) {
        return ok({ total: 1, active: 1, low_stock: 1, zero_stock: 0, total_value: 40 });
      }
      if (u.startsWith("/api/inventory/materials/") && u.includes("/movements")) {
        return ok({
          transactions: [
            {
              id: "t1",
              type: "purchase",
              qty_change: 5,
              qty_after: 9,
              branch_name: "Main",
              note: "restock",
              created_at: "2026-12-16T10:00:00.000Z",
            },
          ],
          total: 1,
        });
      }
      if (u.startsWith("/api/inventory/categories")) return ok({ categories: [] });
      if (u.startsWith("/api/inventory")) {
        return ok({
          items,
          facets: { type: { food: 1 }, status: { active: 1 }, categories: {} },
        });
      }
      return ok({});
    };
  }

  it("KPI cards are keyboard buttons and toggle the alert filter", async () => {
    const calls = [];
    const window = await loadPage("materials.html", polishFetch(calls));
    await flushAll(12);
    const doc = window.document;

    const low = doc.querySelector('[data-kpi="low"]');
    expect(low.getAttribute("role")).toBe("button");
    expect(low.getAttribute("tabindex")).toBe("0");
    expect(low.getAttribute("aria-pressed")).toBe("false");
    const value = doc.querySelector('[data-kpi="value"]');
    expect(value.hasAttribute("role")).toBe(false);

    low.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flushAll(10);
    const alertCall = calls
      .filter((c) => c.url.startsWith("/api/inventory?"))
      .some((c) => c.url.includes("alert=low"));
    expect(alertCall).toBe(true);
    expect(doc.querySelector('[data-kpi="low"]').getAttribute("aria-pressed")).toBe("true");
  });

  it("sort headers work from the keyboard and update aria-sort", async () => {
    const calls = [];
    const window = await loadPage("materials.html", polishFetch(calls));
    await flushAll(12);
    const doc = window.document;

    const th = doc.querySelector('th[data-sort="unit_cost"]');
    expect(th.getAttribute("tabindex")).toBe("0");
    expect(th.getAttribute("aria-sort")).toBe("none");

    th.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flushAll(10);
    expect(th.getAttribute("aria-sort")).toBe("ascending");
    const sorted = calls
      .filter((c) => c.url.startsWith("/api/inventory?"))
      .some((c) => c.url.includes("sort=unit_cost") && c.url.includes("order=asc"));
    expect(sorted).toBe(true);
  });

  it("action menu exposes aria-expanded and closes with Escape", async () => {
    const calls = [];
    const window = await loadPage("materials.html", polishFetch(calls));
    await flushAll(12);
    const doc = window.document;

    const btn = doc.querySelector('[data-menu="m1"]');
    const panel = doc.getElementById("menu-m1");
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(btn.getAttribute("aria-haspopup")).toBe("true");
    expect(btn.getAttribute("aria-controls")).toBe("menu-m1");
    expect(panel.getAttribute("role")).toBe("menu");

    click(window, btn);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(panel.classList.contains("hidden")).toBe(false);
    expect(panel.querySelector("button").getAttribute("role")).toBe("menuitem");

    doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(panel.classList.contains("hidden")).toBe(true);
  });

  it("purchases button links to the purchase orders section in inventory", async () => {
    const calls = [];
    const window = await loadPage("materials.html", polishFetch(calls));
    await flushAll(12);
    const doc = window.document;

    const btn = doc.getElementById("btnPurchases");
    expect(btn.tagName).toBe("A");
    expect(btn.getAttribute("href")).toBe("/inventory.html#purchases");
    expect(read("frontend/inventory.html")).toContain('id="purchases"');
  });

  it("filters toggle and message area expose aria state", async () => {
    const calls = [];
    const window = await loadPage("materials.html", polishFetch(calls));
    await flushAll(12);
    const doc = window.document;

    const toggle = doc.getElementById("filtersToggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe("filtersPanel");
    click(window, toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const msg = doc.getElementById("msg");
    expect(msg.getAttribute("role")).toBe("status");
    expect(msg.getAttribute("aria-live")).toBe("polite");
  });

  it("row menu links to recipes and opens the movements modal with filters", async () => {
    const calls = [];
    const window = await loadPage("materials.html", polishFetch(calls));
    await flushAll(12);
    const doc = window.document;

    const link = doc.querySelector('#menu-m1 a[role="menuitem"]');
    expect(link.getAttribute("href")).toBe("/recipes.html?ingredient_id=m1");

    click(window, doc.querySelector('[data-menu="m1"]'));
    click(window, doc.querySelector('[data-movements="m1"]'));
    await flushAll(10);
    expect(doc.getElementById("movementsModal").classList.contains("hidden")).toBe(false);
    const mvCall = calls.find((c) => c.url.startsWith("/api/inventory/materials/m1/movements?"));
    expect(mvCall).toBeTruthy();
    expect(mvCall.url).toContain("limit=100");
    expect(doc.querySelectorAll("#movementsBody tr")).toHaveLength(1);
    expect(doc.getElementById("movementsBody").textContent).toContain("restock");

    doc.getElementById("mvType").value = "waste";
    click(window, doc.getElementById("mvRefresh"));
    await flushAll(10);
    const filtered = calls.filter((c) => c.url.startsWith("/api/inventory/materials/m1/movements?")).pop();
    expect(filtered.url).toContain("type=waste");

    doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(doc.getElementById("movementsModal").classList.contains("hidden")).toBe(true);
  });

  it("shows per-option filter counts from facets", async () => {
    const calls = [];
    const window = await loadPage("materials.html", polishFetch(calls));
    await flushAll(12);
    const doc = window.document;
    const food = Array.from(doc.getElementById("fType").options).find((o) => o.value === "food");
    expect(food.textContent).toContain("(1)");
  });

  it("opens the add form as a modal and closes it from cancel", async () => {
    const calls = [];
    const window = await loadPage("materials.html", polishFetch(calls));
    await flushAll(12);
    const doc = window.document;

    expect(doc.getElementById("materialModal").classList.contains("hidden")).toBe(true);
    click(window, doc.getElementById("btnAdd"));
    expect(doc.getElementById("materialModal").classList.contains("hidden")).toBe(false);
    click(window, doc.getElementById("resetForm"));
    expect(doc.getElementById("materialModal").classList.contains("hidden")).toBe(true);
  });
});

describe("orders print recovery (Stage 8)", () => {
  const recovery = {
    stale_minutes: 5,
    failed: [
      {
        id: "job1",
        type: "receipt",
        station: "cashier",
        attempts: 5,
        last_error: "printer offline",
      },
    ],
    stuck: [
      {
        id: "job2",
        type: "kitchen_ticket",
        station: "kitchen",
        attempts: 1,
        last_error: null,
      },
    ],
  };

  function ordersFetch(calls, options = {}) {
    let recoveryCalls = 0;
    return (url, init = {}) => {
      const u = String(url);
      const method = (init.method || "GET").toUpperCase();
      calls.push({ url: u, method, init });
      if (u === "/api/version") return ok({ version: "0.777.113" });
      if (u.startsWith("/api/orders") && method === "GET") return ok({ orders: [], total: 0 });
      if (u.startsWith("/api/refunds")) return ok({ refunds: [] });
      if (u === "/api/print/recovery" && method === "GET") {
        recoveryCalls += 1;
        if (options.recoveryError === "once" && recoveryCalls === 1) {
          return fail(500, { error: { code: "internal_error", message: "recovery unavailable" } });
        }
        return ok(recovery);
      }
      if (u === "/api/print/recovery" && method === "POST") {
        if (options.recoverAllError) {
          return fail(500, { error: { code: "print_recovery_failed", message: "recovery failed" } });
        }
        return ok({ recovered: 2 });
      }
      if (u.includes("/retry") && method === "POST") {
        if (options.retryError) {
          return fail(500, { error: { code: "print_retry_failed", message: "printer down" } });
        }
        return ok({ print_job: { id: "job1", status: "queued" } });
      }
      return ok({});
    };
  }

  it("lists failed and stuck jobs, retries one, and recovers all", async () => {
    const calls = [];
    const window = await loadPage("orders.html", ordersFetch(calls));
    await flushAll(8);
    const doc = window.document;

    const rows = doc.querySelectorAll("#printRecoveryBody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("job1");
    expect(rows[0].textContent).toContain("Failed");
    expect(rows[0].textContent).toContain("printer offline");
    expect(rows[1].textContent).toContain("job2");
    expect(rows[1].textContent).toContain("Stuck");

    const recoveryGets = () =>
      calls.filter((call) => call.url === "/api/print/recovery" && call.method === "GET").length;
    const before = recoveryGets();

    click(window, doc.querySelector("[data-print-retry]"));
    await flushAll(8);
    expect(
      calls.some((call) => call.url === "/api/print/jobs/job1/retry" && call.method === "POST")
    ).toBe(true);
    expect(doc.getElementById("msg").textContent).toBe("The job is back in the print queue");
    expect(recoveryGets()).toBe(before + 1);

    click(window, doc.getElementById("printRecoverAllBtn"));
    await flushAll(8);
    const recoverAll = calls.find(
      (call) => call.url === "/api/print/recovery" && call.method === "POST"
    );
    expect(recoverAll).toBeTruthy();
    expect(JSON.parse(recoverAll.init.body)).toEqual({});
    expect(doc.getElementById("msg").textContent).toBe("2 job(s) returned to the print queue");
    expect(recoveryGets()).toBeGreaterThan(before + 1);
  });

  it("shows the server error when a single retry fails", async () => {
    const calls = [];
    const window = await loadPage("orders.html", ordersFetch(calls, { retryError: true }));
    await flushAll(8);
    click(window, window.document.querySelector("[data-print-retry]"));
    await flushAll(8);
    const msg = window.document.getElementById("msg");
    expect(msg.textContent).toBe("printer down");
    expect(msg.className).toContain("alert-error");
  });

  it("shows the server error when recover-all fails", async () => {
    const calls = [];
    const window = await loadPage("orders.html", ordersFetch(calls, { recoverAllError: true }));
    await flushAll(8);
    click(window, window.document.getElementById("printRecoverAllBtn"));
    await flushAll(8);
    const msg = window.document.getElementById("msg");
    expect(msg.textContent).toBe("recovery failed");
    expect(msg.className).toContain("alert-error");
  });
});
