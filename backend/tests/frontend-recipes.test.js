"use strict";

/**
 * Browser-level checks for the recipes page in jsdom:
 *   * table/cards view toggle;
 *   * expandable rows with food/pack bars and used-in panel;
 *   * category and ingredient filters with per-option counts;
 *   * PDF export with the auth header;
 *   * add/edit modal open and close.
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

async function loadPage(file, fetchImpl, url = `http://localhost/${file}`) {
  const window = makeWindow(read(`frontend/${file}`), url);
  window.fetch = jest.fn(fetchImpl);
  const scripts = Array.from(window.document.querySelectorAll("script[src]"))
    .map((script) => script.getAttribute("src"))
    .filter((src) => src.startsWith("/js/") && src !== "/js/i18n.js");
  for (const src of scripts) window.eval(read(`frontend${src}`));
  await flushAll();
  return window;
}

function click(window, node) {
  node.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
}

const recipes = [
  {
    id: "r1",
    name: "Burger",
    recipe_type: "sold",
    status: "active",
    category_id: "c1",
    price: 50,
    food_cost: 12,
    pack_cost: 2,
    computed_cost: 16,
    fc_pct: 24,
    tc_pct: 32,
    margin: 34,
    suggested_price_fc: 40,
    suggested_price_tc: 45.71,
  },
  {
    id: "r2",
    name: "Sauce",
    recipe_type: "prep",
    status: "active",
    category_id: "c2",
    price: 0,
    food_cost: 5,
    pack_cost: 0,
    computed_cost: 5,
    fc_pct: 0,
    tc_pct: 0,
    margin: -5,
    suggested_price_fc: null,
    suggested_price_tc: 14.29,
  },
];

const facets = {
  type: { sold: 1, prep: 1 },
  status: { active: 2, archived: 0, suspended: 0 },
  categories: { c1: 1, c2: 1 },
};

function recipesFetch(calls) {
  return (url, init = {}) => {
    const u = String(url);
    const method = (init.method || "GET").toUpperCase();
    calls.push({ url: u, method, init, headers: init.headers || {} });
    if (u === "/api/version") return ok({ version: "0.777.123" });
    if (u === "/api/menu") {
      return ok({
        categories: [
          { id: "c1", name: "Mains" },
          { id: "c2", name: "Sauces" },
        ],
      });
    }
    if (u === "/api/inventory") {
      return ok({ items: [{ id: "i1", name: "Beef", unit: "kg" }] });
    }
    if (u === "/api/recipes/targets") return ok({ targets: { fc_pct: 30, tc_pct: 35 } });
    if (u === "/api/recipes/r1/pdf") {
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => null },
        blob: () => Promise.resolve({ type: "application/pdf" }),
        json: () => Promise.resolve({}),
      });
    }
    if (u === "/api/recipes/r1/cost") {
      return ok({
        cost: recipes[0],
        targets: { fc_pct: 30, tc_pct: 35 },
      });
    }
    if (u === "/api/recipes/r1") {
      return ok({
        recipe: {
          ...recipes[0],
          lines: [{ id: "l1", name: "Beef", qty_per_unit: 0.2, unit: "kg" }],
          used_in: [{ id: "r2", name: "Sauce" }],
        },
        targets: { fc_pct: 30, tc_pct: 35 },
      });
    }
    if (u.startsWith("/api/recipes?")) return ok({ recipes, targets: { fc_pct: 30, tc_pct: 35 }, facets });
    return ok({});
  };
}

describe("recipes page redesign", () => {
  it("toggles between table and cards views", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    await flushAll(10);
    const doc = window.document;

    expect(doc.querySelectorAll("#recipesBody tr")).toHaveLength(2);
    expect(doc.getElementById("recipesCards").classList.contains("hidden")).toBe(true);

    click(window, doc.getElementById("viewCards"));
    expect(doc.getElementById("recipesCards").classList.contains("hidden")).toBe(false);
    expect(doc.getElementById("recipesTableWrap").classList.contains("hidden")).toBe(true);
    expect(doc.getElementById("viewCards").getAttribute("aria-pressed")).toBe("true");
    expect(doc.querySelectorAll("#recipesCards .card")).toHaveLength(2);
    expect(doc.querySelector("#recipesCards .card").textContent).toContain("Burger");
  });

  it("expands a row with food/pack bars and used-in details", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    await flushAll(10);
    const doc = window.document;

    click(window, doc.querySelector('[data-expand="r1"]'));
    await flushAll(10);

    const detail = doc.querySelector('#recipesBody .detail-row[data-detail="r1"]');
    expect(detail).toBeTruthy();
    expect(detail.querySelector(".bar-food")).toBeTruthy();
    expect(detail.querySelector(".bar-pack")).toBeTruthy();
    expect(detail.textContent).toContain("Sauce");
    expect(detail.textContent).toContain("مقترح FC");
    expect(calls.some((c) => c.url === "/api/recipes/r1" && c.method === "GET")).toBe(true);

    click(window, doc.querySelector('[data-expand="r1"]'));
    await flushAll(6);
    expect(doc.querySelector('#recipesBody .detail-row[data-detail="r1"]')).toBeFalsy();
  });

  it("sends category and ingredient filters and shows option counts", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    await flushAll(10);
    const doc = window.document;

    const soldOption = Array.from(doc.getElementById("fType").options).find((o) => o.value === "sold");
    expect(soldOption.textContent).toContain("(1)");
    const catOption = Array.from(doc.getElementById("fCategory").options).find((o) => o.value === "c1");
    expect(catOption.textContent).toContain("(1)");

    doc.getElementById("fCategory").value = "c1";
    doc.getElementById("fIngredient").value = "i1";
    click(window, doc.getElementById("applyFilters"));
    await flushAll(8);

    const listCall = calls.filter((c) => c.url.startsWith("/api/recipes?")).pop();
    const query = new URLSearchParams(listCall.url.split("?")[1]);
    expect(query.get("category_id")).toBe("c1");
    expect(query.get("ingredient_id")).toBe("i1");
    expect(doc.getElementById("recipeFilterBadge").textContent).toBe("2");
  });

  it("prefills the ingredient filter from the URL", async () => {
    const calls = [];
    await loadPage(
      "recipes.html",
      recipesFetch(calls),
      "http://localhost/recipes.html?ingredient_id=i1"
    );
    await flushAll(10);
    const listCall = calls.filter((c) => c.url.startsWith("/api/recipes?")).pop();
    const query = new URLSearchParams(listCall.url.split("?")[1]);
    expect(query.get("ingredient_id")).toBe("i1");
  });

  it("exports a recipe PDF with the auth header and downloads it", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    await flushAll(10);
    const doc = window.document;
    window.URL.createObjectURL = jest.fn(() => "blob:recipe");
    window.URL.revokeObjectURL = jest.fn();
    const anchorClick = jest.fn();
    window.HTMLAnchorElement.prototype.click = anchorClick;

    click(window, doc.querySelector('[data-pdf="r1"]'));
    await flushAll(10);

    const pdfCall = calls.find((c) => c.url === "/api/recipes/r1/pdf");
    expect(pdfCall).toBeTruthy();
    expect(pdfCall.headers.Authorization || pdfCall.headers.authorization).toMatch(/^Bearer /);
    expect(window.URL.createObjectURL).toHaveBeenCalled();
    expect(anchorClick).toHaveBeenCalled();
    expect(doc.getElementById("msg").textContent).toBe("تم تصدير PDF");
  });

  it("opens the add and edit modal and closes it from cancel", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    await flushAll(10);
    const doc = window.document;

    expect(doc.getElementById("recipeModal").classList.contains("hidden")).toBe(true);
    click(window, doc.getElementById("btnAddRecipe"));
    expect(doc.getElementById("recipeModal").classList.contains("hidden")).toBe(false);

    click(window, doc.getElementById("resetRecipeForm"));
    expect(doc.getElementById("recipeModal").classList.contains("hidden")).toBe(true);

    click(window, doc.querySelector('[data-edit="r1"]'));
    expect(doc.getElementById("recipeModal").classList.contains("hidden")).toBe(false);
    expect(doc.getElementById("recipeForm").elements.namedItem("name").value).toBe("Burger");
  });
});
