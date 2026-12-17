"use strict";

const path = require("node:path");

const { pool } = require("../db/pool");
const { handleError } = require("../lib/http-error");
const { normalizeTargets, computeAll } = require("../lib/recipe-cost");

const PDF_FONT_DIR = path.join(__dirname, "..", "..", "assets", "fonts");
const PDF_FONT_REGULAR = path.join(PDF_FONT_DIR, "Amiri-Regular.ttf");
const PDF_FONT_BOLD = path.join(PDF_FONT_DIR, "Amiri-Bold.ttf");

const DEFAULT_CATEGORIES = [
  { name: "وجبات رئيسية", kind: "dish", is_sellable: true, sort_order: 1 },
  { name: "مشروبات", kind: "dish", is_sellable: true, sort_order: 2 },
  { name: "مقبلات", kind: "dish", is_sellable: true, sort_order: 3 },
  { name: "حلويات", kind: "dish", is_sellable: true, sort_order: 4 },
  { name: "إضافات", kind: "dish", is_sellable: false, sort_order: 5 },
  { name: "تحضيرات", kind: "prep", is_sellable: true, sort_order: 6 },
  { name: "تحضيرات أساسية", kind: "basic_prep", is_sellable: true, sort_order: 7 },
];

const KINDS = new Set(["dish", "prep", "basic_prep"]);
const STATUSES = new Set(["active", "paused", "archived"]);
const PORTION_MODES = new Set(["count", "weight", "volume"]);
const OUTPUT_UNITS = new Set(["g", "ml"]);

const KIND_LABELS = { dish: "طبق", prep: "تحضير", basic_prep: "تحضير أساسي" };
const STATUS_LABELS = { active: "نشط", paused: "متوقف", archived: "مؤرشف" };

const SORTS = [
  "name_asc", "name_desc", "cost_desc", "cost_asc", "fc_desc", "fc_asc",
  "tc_desc", "tc_asc", "margin_desc", "margin_asc", "price_desc", "price_asc",
  "newest",
];

function isUuid(value) {
  return /^[0-9a-f-]{36}$/i.test(String(value || ""));
}

function badRequest(res, message) {
  return res.status(400).json({ error: { code: "validation_error", message } });
}

function numOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function getTargets(restaurantId, client = pool) {
  const r = await client.query("SELECT settings FROM restaurants WHERE id = $1", [restaurantId]);
  const s = (r.rows[0] && r.rows[0].settings) || {};
  return normalizeTargets(s.recipe_targets);
}

async function ensureDefaultCategories(restaurantId, client = pool) {
  const existing = await client.query(
    "SELECT COUNT(*)::int AS c FROM recipe_categories WHERE restaurant_id = $1",
    [restaurantId]
  );
  if (existing.rows[0].c > 0) return;
  for (const c of DEFAULT_CATEGORIES) {
    await client.query(
      `INSERT INTO recipe_categories (restaurant_id, name, kind, is_sellable, sort_order)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (restaurant_id, name) DO NOTHING`,
      [restaurantId, c.name, c.kind, c.is_sellable, c.sort_order]
    );
  }
}

async function loadWorkspace(restaurantId) {
  await ensureDefaultCategories(restaurantId);
  const [recipeRes, lineRes, materialRes, catRes] = await Promise.all([
    pool.query(
      `SELECT r.*, c.name AS category_name, c.kind AS kind, c.is_sellable AS category_sellable
         FROM recipes r
         JOIN recipe_categories c ON c.id = r.recipe_category_id
        WHERE r.restaurant_id = $1
        ORDER BY r.sort_order, r.name`,
      [restaurantId]
    ),
    pool.query(
      `SELECT id, recipe_id, material_id, sub_recipe_id, group_type, qty, sort_order
         FROM recipe_lines WHERE restaurant_id = $1 ORDER BY sort_order, created_at`,
      [restaurantId]
    ),
    pool.query(
      `SELECT id, name, sku, unit, purchase_unit, unit_cost, conversion_factor, yield_pct,
              material_type, category_id, status, pack_size
         FROM inventory_items WHERE restaurant_id = $1 ORDER BY name`,
      [restaurantId]
    ),
    pool.query(
      `SELECT id, name, kind, is_sellable, sort_order
         FROM recipe_categories WHERE restaurant_id = $1 ORDER BY sort_order, name`,
      [restaurantId]
    ),
  ]);

  const materialsById = new Map(materialRes.rows.map((m) => [m.id, m]));
  const rawRecipes = recipeRes.rows.map((row) => ({
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    name_en: row.name_en,
    description: row.description,
    code: row.code,
    recipe_category_id: row.recipe_category_id,
    category_id: row.recipe_category_id,
    category_name: row.category_name,
    category: { id: row.recipe_category_id, name: row.category_name, kind: row.kind, is_sellable: row.category_sellable },
    kind: row.kind,
    is_sellable: row.category_sellable,
    price: Number(row.price),
    waste_rate_pct: Number(row.waste_rate_pct),
    extra_labor: Number(row.extra_labor),
    extra_packaging: Number(row.extra_packaging),
    extra_overhead: Number(row.extra_overhead),
    portion_mode: row.portion_mode,
    servings_per_batch: numOrNull(row.servings_per_batch),
    portion_size: numOrNull(row.portion_size),
    output_qty: numOrNull(row.output_qty),
    output_unit: row.output_unit,
    mix_weight_pct: Number(row.mix_weight_pct || 0),
    fc_target: numOrNull(row.fc_target),
    tc_target: numOrNull(row.tc_target),
    sold_standalone: row.sold_standalone,
    status: row.status,
    sort_order: row.sort_order,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));
  const targets = await getTargets(restaurantId);
  const computed = computeAll({
    recipes: rawRecipes,
    lines: lineRes.rows,
    materials: materialsById,
    targets,
  });
  return {
    recipes: computed.items,
    byId: computed.byId,
    rawRecipes,
    rawById: new Map(rawRecipes.map((r) => [r.id, r])),
    linesByRecipe: lineRes.rows.reduce((map, line) => {
      if (!map.has(line.recipe_id)) map.set(line.recipe_id, []);
      map.get(line.recipe_id).push(line);
      return map;
    }, new Map()),
    materials: materialRes.rows,
    materialsById,
    categories: catRes.rows,
    targets,
  };
}

function decorateRecipe(item, ws) {
  const lines = (item.lines || []).map((line) => {
    const mat = line.material_id ? ws.materialsById.get(line.material_id) : null;
    const sub = line.sub_recipe_id ? ws.rawById.get(line.sub_recipe_id) : null;
    return {
      id: line.id,
      material_id: line.material_id || null,
      sub_recipe_id: line.sub_recipe_id || null,
      name: sub ? sub.name : (mat ? mat.name : "—"),
      unit: line.unit || (mat ? mat.unit : null),
      group_type: line.group_type,
      qty: line.qty,
      qty_per_unit: line.qty,
      material_type: mat ? mat.material_type : null,
      status: mat ? mat.status : (sub ? sub.status : null),
      ap_price: line.ap_price ?? null,
      ep_price: line.ep_price ?? null,
      ap_qty: line.ap_qty ?? null,
      ep_qty: line.ep_qty ?? null,
      yield_pct: line.yield_pct ?? (mat ? Number(mat.yield_pct) : null),
      line_cost: line.line_cost ?? null,
      error: line.error || null,
    };
  });
  const usedIn = (item.used_in || []).map((u) => ({ id: u.id, name: u.name }));
  return {
    ...item,
    category: item.category
      ? { id: item.category.id, name: item.category.name, kind: item.category.kind, is_sellable: item.category.is_sellable }
      : null,
    kind_label: KIND_LABELS[item.kind] || item.kind,
    status_label: STATUS_LABELS[item.status] || item.status,
    lines,
    line_count: lines.length,
    used_in: usedIn,
    used_in_count: usedIn.length,
    used_in_ids: undefined,
  };
}

function ingredientClosure(item, ws) {
  const ids = new Set();
  const walk = (recipeId, seen) => {
    if (seen.has(recipeId)) return;
    seen.add(recipeId);
    for (const line of ws.linesByRecipe.get(recipeId) || []) {
      if (line.material_id) ids.add(line.material_id);
      if (line.sub_recipe_id) walk(line.sub_recipe_id, seen);
    }
  };
  walk(item.id, new Set());
  return ids;
}

function sortRecipes(items, sort) {
  const value = (item, key) => {
    if (key === "name") return String(item.name || "").toLowerCase();
    return item[key] == null ? null : Number(item[key]);
  };
  const cfg = {
    name_asc: ["name", "asc"],
    name_desc: ["name", "desc"],
    cost_desc: ["portion_cost", "desc"],
    cost_asc: ["portion_cost", "asc"],
    fc_desc: ["fc_pct", "desc"],
    fc_asc: ["fc_pct", "asc"],
    tc_desc: ["tc_pct", "desc"],
    tc_asc: ["tc_pct", "asc"],
    margin_desc: ["margin", "desc"],
    margin_asc: ["margin", "asc"],
    price_desc: ["price", "desc"],
    price_asc: ["price", "asc"],
    newest: ["created_at", "desc"],
  }[sort] || ["name", "asc"];

  const [key, dir] = cfg;
  const mul = dir === "desc" ? -1 : 1;
  return [...items].sort((a, b) => {
    const av = key === "created_at" ? new Date(a.created_at).getTime() : value(a, key);
    const bv = key === "created_at" ? new Date(b.created_at).getTime() : value(b, key);
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    if (av < bv) return -1 * mul;
    if (av > bv) return 1 * mul;
    return String(a.name || "").localeCompare(String(b.name || ""), "ar");
  });
}

function buildFacets(items, ws) {
  const facets = {
    total: items.length,
    kind: { dish: 0, prep: 0, basic_prep: 0 },
    status: { active: 0, paused: 0, archived: 0 },
    alerts: {},
    categories: {},
    materials: {},
  };
  const options = [
    ...ws.materials.map((m) => ({ value: m.id, label: `${m.name} (${m.unit})` })),
    ...ws.categories.map((c) => ({ value: c.id, label: c.name })),
  ];
  for (const item of items) {
    if (facets.kind[item.kind] != null) facets.kind[item.kind] += 1;
    if (facets.status[item.status] != null) facets.status[item.status] += 1;
    if (item.recipe_category_id) {
      facets.categories[item.recipe_category_id] = (facets.categories[item.recipe_category_id] || 0) + 1;
    }
    for (const alert of item.alerts || []) {
      facets.alerts[alert.code] = (facets.alerts[alert.code] || 0) + 1;
    }
    for (const id of ingredientClosure(item, ws)) {
      facets.materials[id] = (facets.materials[id] || 0) + 1;
    }
  }
  return { ...facets, options };
}

async function listRecipes(req, res) {
  const restaurantId = req.restaurant_id;
  const q = String(req.query.q || req.query.search || "").trim().toLowerCase();
  const kindRaw = String(req.query.kind || req.query.type || "").trim();
  const kind = kindRaw === "sold" ? "dish" : kindRaw;
  const statusRaw = String(req.query.status || "").trim();
  const status = statusRaw === "suspended" ? "paused" : statusRaw;
  const categoryId = String(req.query.category_id || "").trim();
  const ingredientId = String(req.query.ingredient_id || "").trim();
  const alert = String(req.query.alert || "").trim();
  const sort = String(req.query.sort || "name_asc").trim();

  if (kind && !KINDS.has(kind)) return badRequest(res, "invalid kind filter");
  if (status && status !== "all" && !STATUSES.has(status)) return badRequest(res, "invalid status filter");
  if (categoryId && !isUuid(categoryId)) return badRequest(res, "invalid category_id");
  if (ingredientId && !isUuid(ingredientId)) return badRequest(res, "invalid ingredient_id");
  if (alert && !["high_fc", "high_tc", "cost_error", "no_price", "estimated_output", "unused"].includes(alert)) {
    return badRequest(res, "invalid alert filter");
  }
  if (sort && !SORTS.includes(sort)) return badRequest(res, "invalid sort");

  try {
    const ws = await loadWorkspace(restaurantId);
    const all = ws.recipes.map((item) => decorateRecipe(item, ws));
    const facets = buildFacets(all, ws);

    let items = all;
    if (kind) items = items.filter((i) => i.kind === kind);
    if (status && status !== "all") items = items.filter((i) => i.status === status);
    else if (!status) items = items.filter((i) => i.status === "active");
    if (categoryId) items = items.filter((i) => i.recipe_category_id === categoryId);
    if (ingredientId) items = items.filter((i) => ingredientClosure(i, ws).has(ingredientId));
    if (alert) items = items.filter((i) => (i.alerts || []).some((a) => a.code === alert));
    if (q) {
      items = items.filter((i) => {
        const haystack = [
          i.name,
          i.name_en,
          i.code,
          i.category_name,
          ...(i.lines || []).map((l) => l.name),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return haystack.includes(q);
      });
    }
    items = sortRecipes(items, sort).map((i) => ({ ...i, used_in_ids: undefined }));
    res.json({
      recipes: items,
      shown: items.length,
      total: all.length,
      all_total: all.length,
      targets: ws.targets,
      facets,
      categories: ws.categories,
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function getRecipe(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!isUuid(id)) return badRequest(res, "invalid id");
  try {
    const ws = await loadWorkspace(restaurantId);
    const raw = ws.rawById.get(id);
    if (!raw) return res.status(404).json({ error: { code: "not_found", message: "recipe not found" } });
    const recipe = decorateRecipe(ws.byId.get(id), ws);
    res.json({ recipe, targets: ws.targets });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function getRecipeCost(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!isUuid(id)) return badRequest(res, "invalid id");
  try {
    const ws = await loadWorkspace(restaurantId);
    if (!ws.rawById.has(id)) {
      return res.status(404).json({ error: { code: "not_found", message: "recipe not found" } });
    }
    const recipe = decorateRecipe(ws.byId.get(id), ws);
    res.json({ cost: recipe, targets: ws.targets });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function resolveCategory(restaurantId, body, client = pool) {
  let categoryId = body.recipe_category_id || body.category_id || null;
  if (typeof categoryId === "string") categoryId = categoryId.trim();
  if (categoryId) {
    if (!isUuid(categoryId)) return { error: "invalid category_id" };
    const cat = await client.query(
      "SELECT id, name, kind, is_sellable FROM recipe_categories WHERE id = $1 AND restaurant_id = $2",
      [categoryId, restaurantId]
    );
    if (cat.rows.length === 0) return { error: "category not found for this restaurant" };
    return { category: cat.rows[0] };
  }
  await ensureDefaultCategories(restaurantId, client);
  const wantedKind = body.recipe_type === "prep" ? "prep" : "dish";
  const cat = await client.query(
    `SELECT id, name, kind, is_sellable FROM recipe_categories
      WHERE restaurant_id = $1 AND kind = $2 ORDER BY sort_order, name LIMIT 1`,
    [restaurantId, wantedKind]
  );
  if (cat.rows.length === 0) {
    const fallback = await client.query(
      "SELECT id, name, kind, is_sellable FROM recipe_categories WHERE restaurant_id = $1 ORDER BY sort_order, name LIMIT 1",
      [restaurantId]
    );
    if (fallback.rows.length === 0) return { error: "category is required" };
    return { category: fallback.rows[0] };
  }
  return { category: cat.rows[0] };
}

function parseRecipeFields(body, { create = false } = {}) {
  const out = {};
  const errors = [];
  const has = (key) => Object.prototype.hasOwnProperty.call(body, key);

  if (create || has("name")) {
    const name = body.name == null ? "" : String(body.name).trim();
    if (!name) errors.push("name is required");
    else if (name.length > 140) errors.push("name is too long");
    out.name = name;
  }
  for (const key of ["name_en", "description", "code"]) {
    if (has(key)) out[key] = body[key] == null || String(body[key]).trim() === "" ? null : String(body[key]).trim();
  }
  if (create || has("price")) {
    const price = body.price == null || body.price === "" ? 0 : Number(body.price);
    if (!Number.isFinite(price) || price < 0) errors.push("price must be non-negative");
    else out.price = price;
  }
  if (create || has("waste_rate_pct")) {
    const w = body.waste_rate_pct == null || body.waste_rate_pct === "" ? 0 : Number(body.waste_rate_pct);
    if (!Number.isFinite(w) || w < 0 || w > 100) errors.push("waste_rate_pct must be 0-100");
    else out.waste_rate_pct = w;
  }
  for (const key of ["extra_labor", "extra_packaging", "extra_overhead"]) {
    if (create || has(key)) {
      const v = body[key] == null || body[key] === "" ? 0 : Number(body[key]);
      if (!Number.isFinite(v) || v < 0) errors.push(`${key} must be non-negative`);
      else out[key] = v;
    }
  }
  if (create || has("mix_weight_pct")) {
    const v = body.mix_weight_pct == null || body.mix_weight_pct === "" ? 0 : Number(body.mix_weight_pct);
    if (!Number.isFinite(v) || v < 0 || v > 100) errors.push("mix_weight_pct must be 0-100");
    else out.mix_weight_pct = v;
  }
  if (create || has("portion_mode")) {
    const pm = body.portion_mode == null || body.portion_mode === "" ? "count" : String(body.portion_mode).trim();
    if (!PORTION_MODES.has(pm)) errors.push("portion_mode must be count, weight or volume");
    else out.portion_mode = pm;
  }
  for (const key of ["servings_per_batch", "portion_size", "output_qty"]) {
    if (create || has(key)) {
      const raw = body[key];
      if (raw === null || raw === undefined || raw === "") {
        out[key] = key === "servings_per_batch" ? 1 : null;
      } else {
        const v = Number(raw);
        if (!Number.isFinite(v) || v < 0) errors.push(`${key} must be non-negative`);
        else out[key] = v;
      }
    }
  }
  if (create || has("output_unit")) {
    const unit = body.output_unit == null || body.output_unit === "" ? null : String(body.output_unit).trim();
    if (unit != null && !OUTPUT_UNITS.has(unit)) errors.push("output_unit must be g or ml");
    else out.output_unit = unit;
  }
  for (const key of ["fc_target", "tc_target"]) {
    if (create || has(key)) {
      const raw = body[key];
      if (raw === null || raw === undefined || raw === "") out[key] = null;
      else {
        const v = Number(raw);
        if (!Number.isFinite(v) || v <= 0 || v > 100) errors.push(`${key} must be between 1 and 100`);
        else out[key] = v;
      }
    }
  }
  if (create || has("sold_standalone")) {
    out.sold_standalone = body.sold_standalone === undefined ? true : Boolean(body.sold_standalone);
  }
  if (has("status")) {
    const st = String(body.status || "").trim();
    if (!STATUSES.has(st)) errors.push("status must be active, paused or archived");
    else out.status = st;
  } else if (create) {
    out.status = "active";
  }
  if (has("sort_order")) {
    const v = Number(body.sort_order);
    out.sort_order = Number.isFinite(v) ? Math.trunc(v) : 0;
  }
  return { fields: out, errors };
}

async function validateLines(restaurantId, id, lines, client = pool) {
  const errors = [];
  if (!Array.isArray(lines)) return { errors: ["lines must be an array"], lines: [] };
  if (lines.length > 400) return { errors: ["too many lines"], lines: [] };
  const normalized = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] || {};
    const label = `line ${i + 1}`;
    const materialId = raw.material_id || raw.inventory_item_id || null;
    const subRecipeId = raw.sub_recipe_id || raw.sub_menu_item_id || null;
    if ((materialId && subRecipeId) || (!materialId && !subRecipeId)) {
      errors.push(`${label}: choose either a material or a sub-recipe`);
      continue;
    }
    const qty = Number(raw.qty != null ? raw.qty : raw.qty_per_unit);
    if (!Number.isFinite(qty) || qty <= 0) {
      errors.push(`${label}: qty must be greater than 0`);
      continue;
    }
    let group = raw.group_type === "pack" ? "pack" : "food";
    if (materialId) {
      if (!isUuid(materialId)) {
        errors.push(`${label}: invalid material_id`);
        continue;
      }
      const mat = await client.query(
        "SELECT id, name, status FROM inventory_items WHERE id = $1 AND restaurant_id = $2",
        [materialId, restaurantId]
      );
      if (mat.rows.length === 0) {
        errors.push(`${label}: material not found`);
        continue;
      }
      if (mat.rows[0].status !== "active") {
        errors.push(`${label}: المادة "${mat.rows[0].name}" غير نشطة (متوقفة أو مؤرشفة)`);
        continue;
      }
      normalized.push({ material_id: materialId, sub_recipe_id: null, group_type: group, qty, sort_order: i });
    } else {
      if (!isUuid(subRecipeId)) {
        errors.push(`${label}: invalid sub_recipe_id`);
        continue;
      }
      if (id && subRecipeId === id) {
        errors.push("recipe cannot reference itself");
        continue;
      }
      const sub = await client.query(
        "SELECT id, name, status FROM recipes WHERE id = $1 AND restaurant_id = $2",
        [subRecipeId, restaurantId]
      );
      if (sub.rows.length === 0) {
        errors.push(`${label}: sub-recipe not found`);
        continue;
      }
      if (sub.rows[0].status === "archived") {
        errors.push(`${label}: الوصفة "${sub.rows[0].name}" مؤرشفة`);
        continue;
      }
      group = "food";
      normalized.push({ material_id: null, sub_recipe_id: subRecipeId, group_type: group, qty, sort_order: i });
    }
  }
  return { errors, lines: normalized };
}

async function hasCycle(client, restaurantId, recipeId, proposedLines) {
  const res = await client.query(
    "SELECT recipe_id, sub_recipe_id FROM recipe_lines WHERE restaurant_id = $1 AND sub_recipe_id IS NOT NULL",
    [restaurantId]
  );
  const graph = new Map();
  for (const row of res.rows) {
    if (row.recipe_id === recipeId) continue;
    if (!graph.has(row.recipe_id)) graph.set(row.recipe_id, []);
    graph.get(row.recipe_id).push(row.sub_recipe_id);
  }
  if (proposedLines) {
    graph.set(
      recipeId,
      proposedLines.filter((l) => l.sub_recipe_id).map((l) => l.sub_recipe_id)
    );
  }
  const seen = new Set();
  const stack = [...(graph.get(recipeId) || [])];
  while (stack.length) {
    const next = stack.pop();
    if (next === recipeId) return true;
    if (seen.has(next)) continue;
    seen.add(next);
    for (const child of graph.get(next) || []) stack.push(child);
  }
  return false;
}

async function insertLines(client, restaurantId, recipeId, lines) {
  for (const line of lines) {
    await client.query(
      `INSERT INTO recipe_lines (restaurant_id, recipe_id, material_id, sub_recipe_id, group_type, qty, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [restaurantId, recipeId, line.material_id, line.sub_recipe_id, line.group_type, line.qty, line.sort_order]
    );
  }
}

async function createRecipe(req, res) {
  const restaurantId = req.restaurant_id;
  const body = req.body || {};
  const { fields, errors } = parseRecipeFields(body, { create: true });
  if (errors.length) return badRequest(res, errors.join("; "));
  const client = await pool.connect();
  try {
    await ensureDefaultCategories(restaurantId, client);
    const cat = await resolveCategory(restaurantId, body, client);
    if (cat.error) return badRequest(res, cat.error);
    const lineCheck = await validateLines(restaurantId, null, body.lines || [], client);
    if (lineCheck.errors.length) return badRequest(res, lineCheck.errors.join("; "));

    const dup = await client.query(
      "SELECT 1 FROM recipes WHERE restaurant_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1",
      [restaurantId, fields.name]
    );
    if (dup.rows.length) {
      return res.status(409).json({ error: { code: "conflict", message: "a recipe with this name already exists" } });
    }

    await client.query("BEGIN");
    const cols = ["restaurant_id", "recipe_category_id", ...Object.keys(fields)];
    const params = [restaurantId, cat.category.id, ...Object.values(fields)];
    const placeholders = cols.map((_, i) => `$${i + 1}`);
    const inserted = await client.query(
      `INSERT INTO recipes (${cols.join(", ")}) VALUES (${placeholders.join(", ")}) RETURNING id`,
      params
    );
    const id = inserted.rows[0].id;
    await insertLines(client, restaurantId, id, lineCheck.lines);
    await client.query("COMMIT");
    const ws = await loadWorkspace(restaurantId);
    const recipe = decorateRecipe(ws.byId.get(id), ws);
    res.status(201).json({ recipe, targets: ws.targets });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err && err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "a recipe with this name or code already exists" } });
    }
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

async function updateRecipe(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!isUuid(id)) return badRequest(res, "invalid id");
  const body = req.body || {};
  const { fields, errors } = parseRecipeFields(body, { create: false });
  if (errors.length) return badRequest(res, errors.join("; "));
  const client = await pool.connect();
  try {
    const existing = await client.query(
      "SELECT id, name, status FROM recipes WHERE id = $1 AND restaurant_id = $2",
      [id, restaurantId]
    );
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "recipe not found" } });
    }

    let categoryId = null;
    if (body.recipe_category_id !== undefined || body.category_id !== undefined || body.recipe_type !== undefined) {
      const cat = await resolveCategory(restaurantId, body, client);
      if (cat.error) return badRequest(res, cat.error);
      categoryId = cat.category.id;
    }

    if (fields.name) {
      const dup = await client.query(
        "SELECT 1 FROM recipes WHERE restaurant_id = $1 AND LOWER(name) = LOWER($2) AND id <> $3 LIMIT 1",
        [restaurantId, fields.name, id]
      );
      if (dup.rows.length) {
        return res.status(409).json({ error: { code: "conflict", message: "a recipe with this name already exists" } });
      }
    }

    let lineCheck = null;
    if (body.lines !== undefined) {
      lineCheck = await validateLines(restaurantId, id, body.lines, client);
      if (lineCheck.errors.length) return badRequest(res, lineCheck.errors.join("; "));
      if (await hasCycle(client, restaurantId, id, lineCheck.lines)) {
        return badRequest(res, "cycle detected between recipes");
      }
    } else if (body.status === "archived" || body.status === "paused") {
      // no line change
    }

    await client.query("BEGIN");
    const sets = [];
    const params = [];
    for (const [key, value] of Object.entries(fields)) {
      params.push(value);
      sets.push(`${key} = $${params.length}`);
    }
    if (categoryId) {
      params.push(categoryId);
      sets.push(`recipe_category_id = $${params.length}`);
    }
    if (sets.length) {
      params.push(id, restaurantId);
      await client.query(
        `UPDATE recipes SET ${sets.join(", ")}, updated_at = now()
          WHERE id = $${params.length - 1} AND restaurant_id = $${params.length}`,
        params
      );
    }
    if (lineCheck) {
      await client.query("DELETE FROM recipe_lines WHERE recipe_id = $1 AND restaurant_id = $2", [id, restaurantId]);
      await insertLines(client, restaurantId, id, lineCheck.lines);
    }
    await client.query("COMMIT");

    const ws = await loadWorkspace(restaurantId);
    const recipe = decorateRecipe(ws.byId.get(id), ws);
    res.json({ recipe, targets: ws.targets });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err && err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "a recipe with this name or code already exists" } });
    }
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

async function deleteRecipe(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!isUuid(id)) return badRequest(res, "invalid id");
  try {
    const used = await pool.query(
      "SELECT COUNT(*)::int AS c FROM recipe_lines WHERE sub_recipe_id = $1 AND restaurant_id = $2",
      [id, restaurantId]
    );
    if (used.rows[0].c > 0) {
      return res.status(409).json({ error: { code: "conflict", message: "recipe is used in other recipes" } });
    }
    const result = await pool.query(
      "DELETE FROM recipes WHERE id = $1 AND restaurant_id = $2 RETURNING id",
      [id, restaurantId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "recipe not found" } });
    }
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function getRecipeTargets(req, res) {
  try {
    const targets = await getTargets(req.restaurant_id);
    res.json({ targets });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function updateRecipeTargets(req, res) {
  const restaurantId = req.restaurant_id;
  const body = req.body || {};
  const fc = body.fc_pct != null ? Number(body.fc_pct) : null;
  const tc = body.tc_pct != null ? Number(body.tc_pct) : null;
  const pc = body.pricing_constant != null ? Number(body.pricing_constant) : null;
  if (fc != null && (!Number.isFinite(fc) || fc <= 0 || fc > 100)) return badRequest(res, "fc_pct must be 1-100");
  if (tc != null && (!Number.isFinite(tc) || tc <= 0 || tc > 100)) return badRequest(res, "tc_pct must be 1-100");
  if (pc != null && (!Number.isFinite(pc) || pc <= 0 || pc > 10)) return badRequest(res, "pricing_constant must be positive");
  try {
    const current = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [restaurantId]);
    const settings = (current.rows[0] && current.rows[0].settings) || {};
    const existing = normalizeTargets(settings.recipe_targets);
    settings.recipe_targets = {
      fc_pct: fc != null ? fc : existing.fc_pct,
      tc_pct: tc != null ? tc : existing.tc_pct,
      pricing_constant: pc != null ? pc : existing.pricing_constant,
    };
    await pool.query(
      "UPDATE restaurants SET settings = $1::jsonb, updated_at = now() WHERE id = $2",
      [JSON.stringify(settings), restaurantId]
    );
    res.json({ targets: settings.recipe_targets });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function listRecipeCategories(req, res) {
  const restaurantId = req.restaurant_id;
  try {
    await ensureDefaultCategories(restaurantId);
    const result = await pool.query(
      `SELECT c.id, c.name, c.kind, c.is_sellable, c.sort_order,
              (SELECT COUNT(*)::int FROM recipes r WHERE r.recipe_category_id = c.id) AS usage_count
         FROM recipe_categories c
        WHERE c.restaurant_id = $1
        ORDER BY c.sort_order, c.name`,
      [restaurantId]
    );
    res.json({ categories: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function createRecipeCategory(req, res) {
  const restaurantId = req.restaurant_id;
  const body = req.body || {};
  const name = String(body.name || "").trim();
  const kind = String(body.kind || "dish").trim();
  if (!name) return badRequest(res, "name is required");
  if (!KINDS.has(kind)) return badRequest(res, "kind must be dish, prep or basic_prep");
  try {
    const result = await pool.query(
      `INSERT INTO recipe_categories (restaurant_id, name, kind, is_sellable, sort_order)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, kind, is_sellable, sort_order`,
      [restaurantId, name, kind, body.is_sellable !== false, Number.isFinite(Number(body.sort_order)) ? Math.trunc(Number(body.sort_order)) : 0]
    );
    res.status(201).json({ category: result.rows[0] });
  } catch (err) {
    if (err && err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "category already exists" } });
    }
    handleError(res, err, req);
  }
}

async function updateRecipeCategory(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!isUuid(id)) return badRequest(res, "invalid id");
  const body = req.body || {};
  const sets = [];
  const params = [];
  if (body.name !== undefined) {
    const name = String(body.name || "").trim();
    if (!name) return badRequest(res, "name is required");
    params.push(name);
    sets.push(`name = $${params.length}`);
  }
  if (body.kind !== undefined) {
    const kind = String(body.kind || "").trim();
    if (!KINDS.has(kind)) return badRequest(res, "kind must be dish, prep or basic_prep");
    params.push(kind);
    sets.push(`kind = $${params.length}`);
  }
  if (body.is_sellable !== undefined) {
    params.push(Boolean(body.is_sellable));
    sets.push(`is_sellable = $${params.length}`);
  }
  if (body.sort_order !== undefined) {
    const v = Number(body.sort_order);
    params.push(Number.isFinite(v) ? Math.trunc(v) : 0);
    sets.push(`sort_order = $${params.length}`);
  }
  if (!sets.length) return res.json({ ok: true });
  params.push(id, restaurantId);
  try {
    const result = await pool.query(
      `UPDATE recipe_categories SET ${sets.join(", ")}, updated_at = now()
        WHERE id = $${params.length - 1} AND restaurant_id = $${params.length}
        RETURNING id, name, kind, is_sellable, sort_order`,
      params
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "category not found" } });
    }
    res.json({ category: result.rows[0] });
  } catch (err) {
    if (err && err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "category already exists" } });
    }
    handleError(res, err, req);
  }
}

async function deleteRecipeCategory(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!isUuid(id)) return badRequest(res, "invalid id");
  try {
    const inUse = await pool.query(
      "SELECT COUNT(*)::int AS c FROM recipes WHERE restaurant_id = $1 AND recipe_category_id = $2",
      [restaurantId, id]
    );
    if (inUse.rows[0].c > 0) {
      return res.status(409).json({ error: { code: "conflict", message: "category is used by recipes" } });
    }
    const result = await pool.query(
      "DELETE FROM recipe_categories WHERE id = $1 AND restaurant_id = $2 RETURNING id",
      [id, restaurantId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "category not found" } });
    }
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function getRecipeOptions(req, res) {
  const restaurantId = req.restaurant_id;
  try {
    const ws = await loadWorkspace(restaurantId);
    const recipes = ws.recipes.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      status: r.status,
      portion_mode: r.portion_mode,
      output_unit: r.output_unit,
      portion_cost: r.portion_cost,
      cost_per_100: r.cost_per_100,
      category_id: r.recipe_category_id,
    }));
    res.json({
      categories: ws.categories,
      materials: ws.materials,
      recipes,
      targets: ws.targets,
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function getSalesMix(req, res) {
  const restaurantId = req.restaurant_id;
  try {
    const ws = await loadWorkspace(restaurantId);
    const dishes = ws.recipes
      .filter(
        (r) =>
          r.kind === "dish" &&
          r.status === "active" &&
          r.sold_standalone !== false &&
          r.category &&
          r.category.is_sellable !== false
      )
      .map((r) => decorateRecipe(r, ws))
      .map((r) => ({
        id: r.id,
        name: r.name,
        category_name: r.category_name,
        price: r.price,
        portion_cost: r.portion_cost,
        food_cost: r.food_cost,
        fc_pct: r.fc_pct,
        tc_pct: r.tc_pct,
        margin: r.margin,
        suggested_price: r.suggested_price,
        ideal_price: r.ideal_price,
      }));
    res.json({ dishes, targets: ws.targets });
  } catch (err) {
    handleError(res, err, req);
  }
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const src = String(text || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(cell);
      cell = "";
      if (row.some((c) => String(c).trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => String(c).trim() !== "")) rows.push(row);
  if (!rows.length) return [];
  const header = rows[0].map((h) => String(h).trim().toLowerCase());
  return rows.slice(1).map((r) => {
    const obj = {};
    header.forEach((h, i) => {
      obj[h] = r[i] != null ? String(r[i]).trim() : "";
    });
    return obj;
  });
}

const IMPORT_COLUMNS = [
  "recipe_name", "category", "portion_mode", "servings_per_batch", "output_qty", "output_unit",
  "portion_size", "price", "waste_rate_pct", "mix_weight_pct", "fc_target", "tc_target",
  "extra_labor", "extra_packaging", "extra_overhead", "line_type", "item_name", "qty", "group_type",
];

function recipeImportTemplate(req, res) {
  const header = IMPORT_COLUMNS.join(",");
  const rows = [
    ["برجر لحم", "وجبات رئيسية", "count", "1", "", "", "", "120", "5", "", "", "", "5", "0", "2", "material", "لحم بقري", "150", "food"],
    ["برجر لحم", "وجبات رئيسية", "count", "1", "", "", "", "120", "5", "", "", "", "5", "0", "2", "material", "خبز برجر", "1", "food"],
    ["برجر لحم", "وجبات رئيسية", "count", "1", "", "", "", "120", "5", "", "", "", "5", "0", "2", "material", "علبة تغليف", "1", "pack"],
    ["صوص خاص", "تحضيرات أساسية", "weight", "1", "1000", "g", "", "0", "0", "", "", "", "0", "0", "0", "material", "مايونيز", "500", "food"],
    ["صوص خاص", "تحضيرات أساسية", "weight", "1", "1000", "g", "", "0", "0", "", "", "", "0", "0", "0", "material", "كاتشب", "500", "food"],
  ].map((r) => r.map((c) => (String(c).includes(",") ? `"${String(c).replace(/"/g, '""')}"` : c)).join(","));
  const csv = "\uFEFF" + [header, ...rows].join("\n") + "\n";
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="recipes-template.csv"');
  res.send(csv);
}

async function buildImportPreview(restaurantId, rawRows) {
  const rows = Array.isArray(rawRows) ? rawRows : parseCsv(rawRows);
  if (!rows.length) return { error: "rows or csv is required" };
  if (rows.length > 2000) return { error: "too many rows (max 2000)" };
  const ws = await loadWorkspace(restaurantId);
  const catByName = new Map(ws.categories.map((c) => [String(c.name).trim().toLowerCase(), c]));
  const matByName = new Map(ws.materials.map((m) => [String(m.name).trim().toLowerCase(), m]));
  const recipeByName = new Map(ws.rawRecipes.map((r) => [String(r.name).trim().toLowerCase(), r]));

  const groups = new Map();
  const pushError = (g, msg) => {
    if (!g.errors.includes(msg)) g.errors.push(msg);
  };
  const parseOptionalNumber = (raw) => {
    if (raw === "" || raw == null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : NaN;
  };

  rows.forEach((raw, index) => {
    const row = {};
    for (const key of IMPORT_COLUMNS) row[key] = raw[key] != null ? String(raw[key]).trim() : "";
    const name = row.recipe_name || String(raw.name || "").trim();
    const key = name.toLowerCase();
    if (!name) {
      const g = groups.get(`__row_${index}`) || { index: index + 1, name: "", errors: [], lines: [] };
      pushError(g, `row ${index + 1}: recipe_name is required`);
      groups.set(`__row_${index}`, g);
      return;
    }
    if (!groups.has(key)) {
      groups.set(key, {
        index: index + 1,
        name,
        category_name: row.category,
        portion_mode: row.portion_mode || "count",
        servings_per_batch: row.servings_per_batch,
        output_qty: row.output_qty,
        output_unit: row.output_unit,
        portion_size: row.portion_size,
        price: row.price,
        waste_rate_pct: row.waste_rate_pct,
        mix_weight_pct: row.mix_weight_pct,
        fc_target: row.fc_target,
        tc_target: row.tc_target,
        extra_labor: row.extra_labor,
        extra_packaging: row.extra_packaging,
        extra_overhead: row.extra_overhead,
        errors: [],
        lines: [],
        existing: recipeByName.has(key),
      });
    }
    const g = groups.get(key);
    if (row.category && !g.category_name) g.category_name = row.category;

    if (recipeByName.has(key)) {
      pushError(g, "a recipe with this name already exists");
    }
    if (row.category && !catByName.has(row.category.toLowerCase())) {
      pushError(g, `unknown category: ${row.category}`);
    }
    if (row.portion_mode && !PORTION_MODES.has(row.portion_mode)) {
      pushError(g, `invalid portion_mode: ${row.portion_mode}`);
    }
    if (row.output_unit && !OUTPUT_UNITS.has(row.output_unit)) {
      pushError(g, `invalid output_unit: ${row.output_unit}`);
    }
    for (const field of [
      "servings_per_batch", "output_qty", "portion_size", "price", "waste_rate_pct",
      "mix_weight_pct", "fc_target", "tc_target", "extra_labor", "extra_packaging", "extra_overhead",
    ]) {
      const val = parseOptionalNumber(row[field]);
      if (Number.isNaN(val)) pushError(g, `${field} must be a number`);
    }
    const lineQtyRaw = row.qty;
    const lineQty = Number(lineQtyRaw);
    const lineType = row.line_type || "material";
    if (!["material", "sub_recipe"].includes(lineType)) pushError(g, `invalid line_type: ${lineType}`);
    if (!row.item_name) pushError(g, "item_name is required");
    else if (!Number.isFinite(lineQty) || lineQty <= 0) pushError(g, `invalid qty for ${row.item_name}`);
    else if (lineType === "material") {
      const mat = matByName.get(row.item_name.toLowerCase());
      if (!mat) pushError(g, `material not found: ${row.item_name}`);
      else if (mat.status !== "active") pushError(g, `material is not active: ${row.item_name}`);
      else {
        const group = row.group_type === "pack" ? "pack" : "food";
        g.lines.push({ type: "material", id: mat.id, name: mat.name, qty: lineQty, group_type: group });
      }
    } else {
      const sub = recipeByName.get(row.item_name.toLowerCase());
      if (!sub) pushError(g, `sub-recipe not found: ${row.item_name}`);
      else if (sub.id === (recipeByName.get(key) || {}).id) pushError(g, "recipe cannot reference itself");
      else g.lines.push({ type: "sub_recipe", id: sub.id, name: sub.name, qty: lineQty, group_type: "food" });
    }
  });

  const preview = Array.from(groups.values()).map((g) => ({
    index: g.index,
    name: g.name,
    category_name: g.category_name,
    valid: g.errors.length === 0,
    errors: g.errors,
    lines_count: g.lines.length,
    payload: {
      name: g.name,
      category_name: g.category_name,
      portion_mode: g.portion_mode,
      servings_per_batch: g.servings_per_batch,
      output_qty: g.output_qty,
      output_unit: g.output_unit,
      portion_size: g.portion_size,
      price: g.price,
      waste_rate_pct: g.waste_rate_pct,
      mix_weight_pct: g.mix_weight_pct,
      fc_target: g.fc_target,
      tc_target: g.tc_target,
      extra_labor: g.extra_labor,
      extra_packaging: g.extra_packaging,
      extra_overhead: g.extra_overhead,
      lines: g.lines,
      existing: g.existing,
    },
  }));
  return { preview, total: preview.length, valid_count: preview.filter((p) => p.valid).length, invalid_count: preview.filter((p) => !p.valid).length };
}

async function previewRecipeImport(req, res) {
  try {
    const body = req.body || {};
    const rawRows = Array.isArray(body.rows) ? body.rows : body.csv;
    const result = await buildImportPreview(req.restaurant_id, rawRows);
    if (result.error) return badRequest(res, result.error);
    res.json(result);
  } catch (err) {
    handleError(res, err, req);
  }
}

async function commitRecipeImport(req, res) {
  const restaurantId = req.restaurant_id;
  const body = req.body || {};
  const rawRows = Array.isArray(body.rows) ? body.rows : body.csv;
  const client = await pool.connect();
  try {
    const result = await buildImportPreview(restaurantId, rawRows);
    if (result.error) return badRequest(res, result.error);
    const ws = await loadWorkspace(restaurantId);
    const catByName = new Map(ws.categories.map((c) => [String(c.name).trim().toLowerCase(), c]));
    const defaultDish = ws.categories.find((c) => c.kind === "dish") || ws.categories[0];
    const errors = [];
    let created = 0;
    await client.query("BEGIN");
    for (const item of result.preview) {
      if (!item.valid) {
        errors.push({ index: item.index, name: item.name, error: item.errors.join("; ") });
        continue;
      }
      const p = item.payload;
      try {
        await client.query("SAVEPOINT recipe_import_row");
        const cat =
          (p.category_name && catByName.get(p.category_name.toLowerCase())) ||
          defaultDish;
        if (!cat) {
          await client.query("ROLLBACK TO SAVEPOINT recipe_import_row");
          errors.push({ index: item.index, name: item.name, error: "no category available" });
          continue;
        }
        const fields = parseRecipeFields(
          {
            name: p.name,
            price: p.price === "" ? 0 : Number(p.price),
            waste_rate_pct: p.waste_rate_pct === "" ? 0 : Number(p.waste_rate_pct),
            mix_weight_pct: p.mix_weight_pct === "" ? undefined : Number(p.mix_weight_pct),
            portion_mode: p.portion_mode || "count",
            servings_per_batch: p.servings_per_batch === "" ? 1 : Number(p.servings_per_batch),
            portion_size: p.portion_size === "" ? null : Number(p.portion_size),
            output_qty: p.output_qty === "" ? null : Number(p.output_qty),
            output_unit: p.output_unit || null,
            fc_target: p.fc_target === "" ? null : Number(p.fc_target),
            tc_target: p.tc_target === "" ? null : Number(p.tc_target),
            extra_labor: p.extra_labor === "" ? 0 : Number(p.extra_labor),
            extra_packaging: p.extra_packaging === "" ? 0 : Number(p.extra_packaging),
            extra_overhead: p.extra_overhead === "" ? 0 : Number(p.extra_overhead),
          },
          { create: true }
        );
        if (fields.errors.length) {
          await client.query("ROLLBACK TO SAVEPOINT recipe_import_row");
          errors.push({ index: item.index, name: item.name, error: fields.errors.join("; ") });
          continue;
        }
        const dup = await client.query(
          "SELECT 1 FROM recipes WHERE restaurant_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1",
          [restaurantId, fields.fields.name]
        );
        if (dup.rows.length) {
          await client.query("ROLLBACK TO SAVEPOINT recipe_import_row");
          errors.push({ index: item.index, name: item.name, error: "a recipe with this name already exists" });
          continue;
        }
        const cols = ["restaurant_id", "recipe_category_id", ...Object.keys(fields.fields)];
        const params = [restaurantId, cat.id, ...Object.values(fields.fields)];
        const inserted = await client.query(
          `INSERT INTO recipes (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
          params
        );
        const recipeId = inserted.rows[0].id;
        const lines = p.lines.map((l, i) => ({
          material_id: l.type === "material" ? l.id : null,
          sub_recipe_id: l.type === "sub_recipe" ? l.id : null,
          group_type: l.type === "material" ? l.group_type : "food",
          qty: l.qty,
          sort_order: i,
        }));
        for (const line of lines) {
          await client.query(
            `INSERT INTO recipe_lines (restaurant_id, recipe_id, material_id, sub_recipe_id, group_type, qty, sort_order)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [restaurantId, recipeId, line.material_id, line.sub_recipe_id, line.group_type, line.qty, line.sort_order]
          );
        }
        await client.query("RELEASE SAVEPOINT recipe_import_row");
        created += 1;
      } catch (err) {
        await client.query("ROLLBACK TO SAVEPOINT recipe_import_row").catch(() => {});
        errors.push({ index: item.index, name: item.name, error: err.message || "insert failed" });
      }
    }
    await client.query("COMMIT");
    res.json({ created, failed: errors.length, errors, total: result.preview.length });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

async function exportRecipePdf(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!isUuid(id)) return badRequest(res, "invalid id");
  try {
    const ws = await loadWorkspace(restaurantId);
    if (!ws.rawById.has(id)) {
      return res.status(404).json({ error: { code: "not_found", message: "recipe not found" } });
    }
    const recipe = decorateRecipe(ws.byId.get(id), ws);
    const fmt = (v) => (v == null ? "—" : Number(v).toFixed(2));

    const PDFDocument = require("pdfkit");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="recipe-${id}.pdf"`);
    const doc = new PDFDocument({ margin: 40, size: "A4" });
    doc.registerFont("RecipeRegular", PDF_FONT_REGULAR);
    doc.registerFont("RecipeBold", PDF_FONT_BOLD);
    doc.pipe(res);

    doc.font("RecipeBold").fontSize(16).text(`Recipe Card: ${recipe.name || ""}`);
    doc.moveDown(0.3);
    doc.font("RecipeRegular").fontSize(9);
    doc.text(`Type: ${recipe.kind_label}  |  Status: ${recipe.status_label}`);
    if (recipe.category_name) doc.text(`Category: ${recipe.category_name}`);
    doc.text(`Portions: ${recipe.portions == null ? "—" : recipe.portions}  |  Portion cost: ${fmt(recipe.portion_cost)}`);
    doc.moveDown(0.6);

    doc.font("RecipeBold").fontSize(11).text("Costing");
    doc.font("RecipeRegular").fontSize(10);
    doc.text(`Selling price: ${fmt(recipe.price)}`);
    doc.text(`Food cost: ${fmt(recipe.food_cost)}`);
    doc.text(`Packaging: ${fmt(recipe.packaging_cost)}`);
    doc.text(`Waste: ${fmt(recipe.waste_cost)}  |  Extras: ${fmt(recipe.extras_cost)}`);
    doc.text(`Batch cost: ${fmt(recipe.batch_cost)}  |  Total cost / portion: ${fmt(recipe.portion_cost)}`);
    doc.text(`Food Cost %: ${recipe.fc_pct == null ? "—" : recipe.fc_pct.toFixed(2) + "%"} (target ${recipe.fc_target}%)`);
    doc.text(`Total Cost %: ${recipe.tc_pct == null ? "—" : recipe.tc_pct.toFixed(2) + "%"} (target ${recipe.tc_target}%)`);
    doc.text(`Margin: ${fmt(recipe.margin)}`);
    doc.text(`Ideal price (FC target): ${fmt(recipe.ideal_price)}`);
    doc.text(`Suggested price: ${fmt(recipe.suggested_price)}`);
    if (recipe.kind === "basic_prep" && recipe.cost_per_100 != null) {
      doc.text(`Cost per 100 ${recipe.output_unit || "g"}: ${fmt(recipe.cost_per_100)}`);
    }
    doc.moveDown(0.8);

    doc.font("RecipeBold").fontSize(11).text("Ingredients");
    doc.font("RecipeRegular").fontSize(9);
    if (recipe.lines.length === 0) {
      doc.text("No ingredients");
    } else {
      for (const line of recipe.lines) {
        const group = line.group_type === "pack" ? "Packaging" : "Food";
        doc.text(`- ${line.name}: ${line.qty} ${line.unit || ""} [${group}] — ${fmt(line.line_cost)}`);
      }
    }
    doc.moveDown(0.8);
    doc.font("RecipeBold").fontSize(11).text("Used in");
    doc.font("RecipeRegular").fontSize(9);
    doc.text(recipe.used_in.length ? recipe.used_in.map((r) => r.name).join(", ") : "Not used in other recipes");
    doc.end();
  } catch (err) {
    handleError(res, err, req);
  }
}

module.exports = {
  getRecipeTargets,
  listRecipes,
  createRecipe,
  getRecipe,
  updateRecipe,
  deleteRecipe,
  getRecipeCost,
  exportRecipePdf,
  updateRecipeTargets,
  listRecipeCategories,
  createRecipeCategory,
  updateRecipeCategory,
  deleteRecipeCategory,
  getRecipeOptions,
  getSalesMix,
  previewRecipeImport,
  commitRecipeImport,
  recipeImportTemplate,
  ensureDefaultCategories,
  getTargets,
};
