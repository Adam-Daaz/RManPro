"use strict";

/**
 * Browser-level checks for the recipes page in jsdom:
 *   * table/cards view, expandable rows, KPI cards;
 *   * filters and sort query string;
 *   * inline form (add/edit, lines, live cost panel);
 *   * PDF export;
 *   * categories modal and import modal.
 */

const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function flushAll(times = 8) {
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
    blob: () => Promise.resolve(new Blob(["%PDF"], { type: "application/pdf" })),
  });

function makeWindow(html, url) {
  const dom = new JSDOM(html, { url, runScripts: "outside-only" });
  const { window } = dom;
  window.setInterval = () => 0;
  window.addEventListener("error", () => {});
  window.localStorage.setItem("access_token", signedToken({ sub: "u1", role: "admin", exp: 4102444800 }));
  window.localStorage.setItem("user", JSON.stringify({ id: "u1", role: "admin", name: "Admin" }));
  window.localStorage.setItem("rman-lang", "ar");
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
    .map((script) => (script.getAttribute("src") || "").split("?")[0])
    .filter((src) => src.startsWith("/js/") && src !== "/js/i18n.js");
  for (const src of scripts) window.eval(read(`frontend${src}`));
  await flushAll(10);
  return window;
}

function click(window, node) {
  node.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
}

const categories = [
  { id: "c1", name: "Mains", kind: "dish", is_sellable: true, sort_order: 1 },
  { id: "c2", name: "Sauces", kind: "prep", is_sellable: true, sort_order: 2 },
  { id: "c3", name: "Basics", kind: "basic_prep", is_sellable: true, sort_order: 3 },
];

const materials = [
  { id: "m1", name: "Flour", unit: "g", unit_cost: 0.1, conversion_factor: 1, yield_pct: 80, status: "active", material_type: "food" },
  { id: "m2", name: "Box", unit: "pcs", unit_cost: 5, conversion_factor: 1, yield_pct: 100, status: "active", material_type: "packaging" },
];

const targets = { fc_pct: 30, tc_pct: 35, pricing_constant: 0.4 };

const recipeRows = [
  {
    id: "r1",
    name: "Burger",
    recipe_category_id: "c1",
    category_id: "c1",
    category_name: "Mains",
    kind: "dish",
    status: "active",
    price: 40,
    food_cost: 35,
    packaging_cost: 5,
    waste_cost: 3.5,
    extras_cost: 5,
    extras: 5,
    batch_cost: 48.5,
    portions: 4,
    portion_cost: 12.125,
    fc_pct: 21.875,
    tc_pct: 30.3125,
    margin: 27.875,
    ideal_price: 29.1667,
    suggested_price: 45,
    suggested_price_fc: 29.1667,
    menu_item_id: "mi1",
    menu_item_name: "Burger POS",
    menu_item_price: 40,
    cost_per_100: null,
    portion_mode: "count",
    servings_per_batch: 4,
    waste_rate_pct: 10,
    extra_labor: 5,
    extra_packaging: 0,
    extra_overhead: 0,
    fc_target: 30,
    tc_target: 35,
    output_unit: null,
    output_qty: null,
    portion_size: null,
    alerts: [],
    used_in: [],
    used_in_count: 0,
    line_count: 2,
    lines: [
      { id: "l1", material_id: "m1", sub_recipe_id: null, qty: 200, group_type: "food", name: "Flour", unit: "g" },
      { id: "l2", material_id: "m2", sub_recipe_id: null, qty: 1, group_type: "pack", name: "Box", unit: "pcs" },
    ],
  },
  {
    id: "r2",
    name: "Sauce",
    recipe_category_id: "c2",
    category_id: "c2",
    category_name: "Sauces",
    kind: "prep",
    status: "active",
    price: 0,
    food_cost: 10,
    packaging_cost: 0,
    waste_cost: 1,
    extras_cost: 0,
    batch_cost: 11,
    portions: 4,
    portion_cost: 2.75,
    fc_pct: null,
    tc_pct: null,
    margin: null,
    ideal_price: null,
    suggested_price: 10,
    portion_mode: "count",
    servings_per_batch: 4,
    waste_rate_pct: 10,
    extra_labor: 0,
    extra_packaging: 0,
    extra_overhead: 0,
    fc_target: 30,
    tc_target: 35,
    alerts: [{ code: "unused", severity: "amber", label: "غير مستخدمة في وصفة" }],
    used_in: [],
    used_in_count: 0,
    line_count: 0,
    lines: [],
  },
];

function listPayload(query = {}) {
  const status = query.get("status");
  const kind = query.get("kind");
  let rows = recipeRows.slice();
  if (status === "paused") rows = [];
  if (kind === "prep") rows = rows.filter((r) => r.kind !== "dish");
  if (kind === "dish") rows = rows.filter((r) => r.kind === "dish");
  return {
    recipes: rows,
    total: recipesTotal,
    shown: rows.length,
    targets,
    categories,
    facets: {
      total: 2,
      kind: { dish: 1, prep: 1, basic_prep: 0 },
      status: { active: 2, paused: 0, archived: 0 },
      alerts: { unused: 1 },
      categories: { c1: 1, c2: 1 },
      materials: { m1: 1, m2: 1 },
    },
  };
}

let recipesTotal = 2;

function recipesFetch(calls) {
  return (url, init = {}) => {
    const u = String(url);
    const method = (init.method || "GET").toUpperCase();
    calls.push({ url: u, method, init, headers: init.headers || {} });
    if (u === "/api/version") return ok({ version: "0.777.126" });
    if (u === "/api/recipes/targets") return ok({ targets });
    if (u === "/api/recipes/options") {
      return ok({
        categories,
        materials,
        recipes: [
          { id: "r2", name: "Sauce", kind: "prep", status: "active", portion_cost: 2.75, output_unit: null },
          { id: "r3", name: "Base", kind: "basic_prep", status: "active", portion_cost: 0.1, output_unit: "g" },
        ],
        menu_items: [
          { id: "mi1", name: "Burger POS", price: 40, is_active: true, linked_recipe_id: "r1", linked_recipe_name: "Burger" },
          { id: "mi2", name: "Tea POS", price: 8, is_active: true, linked_recipe_id: null, linked_recipe_name: null },
        ],
        targets,
      });
    }
    if (u === "/api/recipes/categories" && method === "GET") {
      return ok({ categories: categories.map((c) => ({ ...c, usage_count: 0 })) });
    }
    if (u.startsWith("/api/recipes?")) {
      return ok(listPayload(new URLSearchParams(u.split("?")[1] || "")));
    }
    if (u === "/api/recipes" && method === "POST") {
      return ok({ recipe: { id: "r9", name: "New" }, targets }, 201);
    }
    if (/^\/api\/recipes\/[^/]+\/pdf$/.test(u)) return ok({});
    if (/^\/api\/recipes\/[^/]+\/history$/.test(u)) {
      return ok({ history: [{ date: "2026-12-17", price: 40, portion_cost: 12.1, fc_pct: 21.8, tc_pct: 30.3, margin: 27.9 }] });
    }
    if (/^\/api\/recipes\/[^/]+\/apply-price$/.test(u) && method === "POST") {
      return ok({ recipe: { id: "r1" }, targets });
    }
    if (u.startsWith("/api/recipes/sales-mix")) {
      return ok({
        from: "2026-12-01",
        to: "2026-12-18",
        medians: { qty: 3, margin: 25 },
        dishes: [
          { id: "r1", name: "Burger", menu_item_name: "Burger POS", qty_sold: 3, revenue: 120, avg_price: 40, portion_cost: 12.125, fc_pct: 21.87, margin: 27.875, total_margin: 83.63, classification: "star", recommendation: "keep" },
        ],
      });
    }
    if (u.startsWith("/api/recipes/purchase-plan")) {
      return ok({
        from: "2026-12-12",
        to: "2026-12-18",
        totals: { required_cost: 60, short_cost: 60, short_items: 1, materials: 1 },
        items: [
          { material_id: "m1", name: "Flour", unit: "g", required_qty: 600, stock_qty: 0, short_qty: 600, unit_cost: 0.1, cost: 60, total_cost: 60 },
        ],
      });
    }
    if (u.startsWith("/api/recipes/waste-report")) {
      return ok({
        from: "2026-12-01",
        to: "2026-12-18",
        totals: { expected_waste: 10, actual_waste: 12, variance: 2, variance_pct: 20 },
        by_recipe: [{ id: "r1", name: "Burger", qty_sold: 3, waste_rate_pct: 10, expected_waste: 10 }],
        by_material: [{ material_id: "m1", name: "Flour", unit: "g", qty: 120, actual_waste: 12 }],
      });
    }
    if (/^\/api\/recipes\/[^/]+$/.test(u) && method === "PATCH") {
      return ok({ recipe: { id: "r1" }, targets });
    }
    if (u === "/api/recipes/import/preview") {
      return ok({
        total: 1,
        valid_count: 1,
        invalid_count: 0,
        preview: [{ index: 1, name: "Imported", category_name: "Mains", lines_count: 1, valid: true, errors: [] }],
      });
    }
    if (u === "/api/recipes/import/commit") return ok({ created: 1, failed: 0, errors: [], total: 1 });
    return ok({});
  };
}

describe("recipes page", () => {
  beforeEach(() => {
    recipesTotal = 2;
  });

  it("renders the 7-column table, KPI cards and expands a row with the cost breakdown", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    const doc = window.document;
    expect(doc.querySelectorAll("#recipesBody tr[data-id]")).toHaveLength(2);
    expect(doc.querySelectorAll("#recipesBody tr[data-id] th")).toHaveLength(0);
    expect(doc.querySelectorAll("#recipesBody tr[data-id] td")).toHaveLength(14);
    expect(doc.getElementById("kpiCards").querySelectorAll(".kpi")).toHaveLength(6);
    expect(doc.getElementById("countLabel").textContent).toBe("2 من 2");

    const expand = doc.querySelector('#recipesBody [data-expand="r1"]');
    expect(expand).toBeTruthy();
    click(window, expand);
    await flushAll(2);
    const detail = doc.querySelector('tr.detail-row[data-detail="r1"]');
    expect(detail).toBeTruthy();
    expect(detail.textContent).toContain("تكلفة الدفعة");
    expect(detail.textContent).toContain("29.17");
    expect(detail.querySelectorAll(".stack-bar span").length).toBe(4);
  });

  it("switches between table and cards view", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    const doc = window.document;
    expect(doc.getElementById("recipesTableWrap").classList.contains("hidden")).toBe(false);
    click(window, doc.getElementById("viewCards"));
    expect(doc.getElementById("recipesTableWrap").classList.contains("hidden")).toBe(true);
    expect(doc.getElementById("recipesCards").classList.contains("hidden")).toBe(false);
    expect(doc.querySelectorAll("#recipesCards .card")).toHaveLength(2);
    click(window, doc.getElementById("viewTable"));
    expect(doc.getElementById("recipesTableWrap").classList.contains("hidden")).toBe(false);
  });

  it("sends the filter and sort fields in the query and updates the badge", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    const doc = window.document;
    doc.getElementById("fCategory").value = "c1";
    doc.getElementById("fIngredient").value = "m1";
    doc.getElementById("fKind").value = "dish";
    doc.getElementById("fSort").value = "cost_desc";
    doc.getElementById("fCategory").dispatchEvent(new window.Event("change", { bubbles: true }));
    await flushAll(8);

    const listCall = calls.filter((c) => c.url.startsWith("/api/recipes?")).pop();
    const query = new URLSearchParams(listCall.url.split("?")[1]);
    expect(query.get("category_id")).toBe("c1");
    expect(query.get("ingredient_id")).toBe("m1");
    expect(query.get("kind")).toBe("dish");
    expect(query.get("sort")).toBe("cost_desc");
    expect(Number(doc.getElementById("recipeFilterBadge").textContent)).toBeGreaterThanOrEqual(3);

    click(window, doc.getElementById("clearFilters"));
    await flushAll(8);
    const cleared = calls.filter((c) => c.url.startsWith("/api/recipes?")).pop();
    const clearedQuery = new URLSearchParams(cleared.url.split("?")[1]);
    expect(clearedQuery.get("sort")).toBe("name_asc");
    expect(clearedQuery.get("category_id")).toBeNull();
  });

  it("prefills the ingredient filter from the URL", async () => {
    const calls = [];
    await loadPage("recipes.html", recipesFetch(calls), "http://localhost/recipes.html?ingredient_id=m1");
    const listCall = calls.filter((c) => c.url.startsWith("/api/recipes?")).pop();
    const query = new URLSearchParams(listCall.url.split("?")[1]);
    expect(query.get("ingredient_id")).toBe("m1");
  });

  it("opens the inline add form, keeps lines in memory and posts them on save", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    const doc = window.document;
    expect(doc.getElementById("recipeFormWrap").classList.contains("hidden")).toBe(true);

    click(window, doc.getElementById("btnAddRecipe"));
    expect(doc.getElementById("recipeFormWrap").classList.contains("hidden")).toBe(false);
    expect(doc.querySelectorAll("#formIngredientsBody tr[data-key]")).toHaveLength(1);

    const form = doc.getElementById("recipeForm");
    form.elements.namedItem("name").value = "New Dish";
    form.elements.namedItem("price").value = "30";
    doc.getElementById("formCategory").value = "c1";
    doc.getElementById("formCategory").dispatchEvent(new window.Event("change", { bubbles: true }));
    const select = doc.querySelector('#formIngredientsBody select[data-field="material_id"]');
    select.value = "m1";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    const qty = doc.querySelector('#formIngredientsBody input[data-field="qty"]');
    qty.value = "200";
    qty.dispatchEvent(new window.Event("input", { bubbles: true }));
    expect(doc.getElementById("formCostPanel").textContent).toContain("25.00");

    click(window, doc.getElementById("btnSaveRecipe"));
    await flushAll(10);
    const post = calls.find((c) => c.url === "/api/recipes" && c.method === "POST");
    expect(post).toBeTruthy();
    const body = JSON.parse(post.init.body);
    expect(body.name).toBe("New Dish");
    expect(body.recipe_category_id).toBe("c1");
    expect(body.lines).toHaveLength(1);
    expect(body.lines[0].material_id).toBe("m1");
    expect(body.lines[0].qty).toBe(200);
    expect(doc.getElementById("recipeFormWrap").classList.contains("hidden")).toBe(true);
  });

  it("edits a recipe: prefills fields and lines, and shows the ideal price in the form", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    const doc = window.document;
    click(window, doc.querySelector('#recipesBody [data-edit="r1"]'));
    expect(doc.getElementById("recipeFormWrap").classList.contains("hidden")).toBe(false);
    expect(doc.getElementById("recipeForm").elements.namedItem("name").value).toBe("Burger");
    expect(doc.querySelectorAll("#formIngredientsBody tr[data-key]")).toHaveLength(1);
    expect(doc.querySelectorAll("#formPacksBody tr[data-key]")).toHaveLength(1);
    expect(doc.getElementById("formCostPanel").textContent).toContain("السعر المثالي");
    click(window, doc.getElementById("btnCancelRecipe"));
    expect(doc.getElementById("recipeFormWrap").classList.contains("hidden")).toBe(true);
  });

  it("switches basic prep to output fields and suggests the output from lines", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    const doc = window.document;
    click(window, doc.getElementById("btnAddRecipe"));
    doc.getElementById("formCategory").value = "c3";
    doc.getElementById("formCategory").dispatchEvent(new window.Event("change", { bubbles: true }));
    expect(doc.getElementById("fieldOutputQty").classList.contains("hidden")).toBe(false);
    expect(doc.getElementById("btnSuggestOutput").classList.contains("hidden")).toBe(false);
    const select = doc.querySelector('#formIngredientsBody select[data-field="material_id"]');
    select.value = "m1";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    const qty = doc.querySelector('#formIngredientsBody input[data-field="qty"]');
    qty.value = "500";
    qty.dispatchEvent(new window.Event("input", { bubbles: true }));
    click(window, doc.getElementById("btnSuggestOutput"));
    expect(doc.getElementById("recipeForm").elements.namedItem("output_qty").value).toBe("500");
    expect(doc.getElementById("recipeForm").elements.namedItem("output_unit").value).toBe("g");
  });

  it("exports a recipe PDF with the auth header and downloads it", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    const doc = window.document;
    window.URL.createObjectURL = jest.fn(() => "blob:recipe");
    window.URL.revokeObjectURL = jest.fn();
    const anchorClick = jest.fn();
    window.HTMLAnchorElement.prototype.click = anchorClick;

    click(window, doc.querySelector('#recipesBody [data-pdf="r1"]'));
    await flushAll(10);

    const pdfCall = calls.find((c) => c.url === "/api/recipes/r1/pdf");
    expect(pdfCall).toBeTruthy();
    expect(pdfCall.headers.Authorization || pdfCall.headers.authorization).toMatch(/^Bearer /);
    expect(window.URL.createObjectURL).toHaveBeenCalled();
    expect(anchorClick).toHaveBeenCalled();
    expect(doc.getElementById("msg").textContent).toBe("تم تصدير PDF");
  });

  it("opens the categories modal and lists editable categories", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    const doc = window.document;
    expect(doc.getElementById("categoriesModal").classList.contains("hidden")).toBe(true);
    click(window, doc.getElementById("btnCategories"));
    await flushAll(8);
    expect(doc.getElementById("categoriesModal").classList.contains("hidden")).toBe(false);
    expect(doc.querySelectorAll("#categoriesList .cat-row")).toHaveLength(3);
    const save = doc.querySelector('[data-cat-save="c1"]');
    save.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    await flushAll(8);
    expect(calls.some((c) => c.method === "PATCH" && c.url === "/api/recipes/categories/c1")).toBe(true);
  });

  it("shows the linked POS item, loads cost history, and applies the suggested price", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    const doc = window.document;
    const expand = doc.querySelector('#recipesBody [data-expand="r1"]');
    click(window, expand);
    await flushAll(10);
    const detail = doc.querySelector('tr.detail-row[data-detail="r1"]');
    expect(detail.textContent).toContain("Burger POS");
    expect(detail.textContent).toContain("سجل التكلفة");
    expect(calls.some((c) => c.url === "/api/recipes/r1/history")).toBe(true);
    const applyBtn = detail.querySelector('[data-apply-price="r1"]');
    expect(applyBtn).toBeTruthy();
    click(window, applyBtn);
    await flushAll(10);
    expect(calls.some((c) => c.url === "/api/recipes/r1/apply-price" && c.method === "POST")).toBe(true);

    click(window, doc.getElementById("btnAddRecipe"));
    expect(doc.getElementById("formMenuItem").querySelectorAll("option").length).toBe(3);
  });

  it("opens the menu engineering, purchase plan, and waste report modals", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    const doc = window.document;

    click(window, doc.getElementById("btnMenuEng"));
    await flushAll(10);
    expect(doc.getElementById("menuEngModal").classList.contains("hidden")).toBe(false);
    expect(doc.getElementById("menuEngBody").textContent).toContain("Burger");
    expect(calls.some((c) => c.url.startsWith("/api/recipes/sales-mix"))).toBe(true);

    click(window, doc.getElementById("btnPurchasePlan"));
    await flushAll(10);
    expect(doc.getElementById("purchaseBody").textContent).toContain("Flour");
    expect(doc.getElementById("purchaseSummary").textContent).toContain("60");
    expect(calls.some((c) => c.url.startsWith("/api/recipes/purchase-plan"))).toBe(true);

    click(window, doc.getElementById("btnWasteReport"));
    await flushAll(10);
    expect(doc.getElementById("wasteByRecipeBody").textContent).toContain("Burger");
    expect(doc.getElementById("wasteByMaterialBody").textContent).toContain("Flour");
    expect(calls.some((c) => c.url.startsWith("/api/recipes/waste-report"))).toBe(true);
  });

  it("previews an imported CSV file before committing", async () => {
    const calls = [];
    const window = await loadPage("recipes.html", recipesFetch(calls));
    const doc = window.document;
    click(window, doc.getElementById("btnImport"));
    expect(doc.getElementById("importModal").classList.contains("hidden")).toBe(false);
    const input = doc.getElementById("importFile");
    const file = new window.File(["recipe_name,category\nX,Mains\n"], "recipes.csv", { type: "text/csv" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
    await flushAll(10);
    expect(doc.getElementById("importSummary").textContent).toContain("صالح 1");
    expect(doc.getElementById("btnImportCommit").classList.contains("hidden")).toBe(false);
    click(window, doc.getElementById("btnImportCommit"));
    await flushAll(8);
    expect(calls.some((c) => c.url === "/api/recipes/import/commit" && c.method === "POST")).toBe(true);
  });
});
