"use strict";

const path = require("node:path");

const { pool } = require("../db/pool");
const { handleError } = require("../lib/http-error");

// Amiri supports Arabic and Latin, and fontkit applies Arabic shaping and RTL
// ordering while pdfkit embeds it. Helvetica has neither Arabic glyphs nor
// shaping, so Arabic recipe and ingredient names came out blank.
const PDF_FONT_DIR = path.join(__dirname, "..", "..", "assets", "fonts");
const PDF_FONT_REGULAR = path.join(PDF_FONT_DIR, "Amiri-Regular.ttf");
const PDF_FONT_BOLD = path.join(PDF_FONT_DIR, "Amiri-Bold.ttf");

const VALID_RECIPE_TYPES = new Set(["sold", "prep"]);
const VALID_RECIPE_STATUSES = new Set(["active", "archived", "suspended"]);

async function getTargets(restaurantId) {
  const r = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [restaurantId]);
  const s = (r.rows[0] && r.rows[0].settings) || {};
  const t = s.recipe_targets || {};
  return {
    fc_pct: Number(t.fc_pct) > 0 ? Number(t.fc_pct) : 30,
    tc_pct: Number(t.tc_pct) > 0 ? Number(t.tc_pct) : 35,
  };
}

function costRowToRecipe(row, targets) {
  const waste = Number(row.waste_rate_pct || 0);
  const food = Number(row.food_cost || 0);
  const pack = Number(row.pack_cost || 0);
  const extras = Number(row.extra_labor || 0) + Number(row.extra_overhead || 0);
  const ingredient = Number(row.ingredient_cost || 0);
  const withWaste = ingredient * (1 + waste / 100);
  const total = withWaste + extras;
  const price = Number(row.price || 0);
  const fcPct = price > 0 ? (food / price) * 100 : 0;
  const tcPct = price > 0 ? (total / price) * 100 : 0;
  const margin = price - total;
  const suggestedFc = targets.fc_pct > 0 && food > 0 ? food / (targets.fc_pct / 100) : null;
  const suggestedTc = targets.tc_pct > 0 && total > 0 ? total / (targets.tc_pct / 100) : null;
  return {
    id: row.id,
    name: row.name,
    name_en: row.name_en,
    code: row.code,
    category_id: row.category_id,
    category_name: row.category_name,
    recipe_type: row.recipe_type,
    status: row.recipe_status,
    price,
    waste_rate_pct: waste,
    extra_labor: Number(row.extra_labor || 0),
    extra_overhead: Number(row.extra_overhead || 0),
    computed_cost: Number(total.toFixed(2)),
    food_cost: Number(food.toFixed(2)),
    pack_cost: Number(pack.toFixed(2)),
    ingredient_cost: Number(ingredient.toFixed(2)),
    extras: Number(extras.toFixed(2)),
    fc_pct: Number(fcPct.toFixed(2)),
    tc_pct: Number(tcPct.toFixed(2)),
    margin: Number(margin.toFixed(2)),
    suggested_price_fc: suggestedFc != null ? Number(suggestedFc.toFixed(2)) : null,
    suggested_price_tc: suggestedTc != null ? Number(suggestedTc.toFixed(2)) : null,
    ingredient_count: Number(row.ingredient_count || 0),
    has_cycle: Boolean(row.has_cycle),
    is_available: row.is_available,
    sort_order: row.sort_order,
  };
}

async function listRecipes(req, res) {
  const restaurantId = req.restaurant_id;
  const type = req.query.type ? String(req.query.type).trim() : "";
  const status = req.query.status ? String(req.query.status).trim() : "";
  const categoryId = req.query.category_id ? String(req.query.category_id).trim() : "";
  const search = (req.query.q || req.query.search) ? String(req.query.q || req.query.search).trim() : "";
  const ingredientId = req.query.ingredient_id ? String(req.query.ingredient_id).trim() : "";
  const alert = req.query.alert ? String(req.query.alert).trim() : "";

  if (type && !VALID_RECIPE_TYPES.has(type)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid type filter" } });
  }
  if (status && status !== "all" && !VALID_RECIPE_STATUSES.has(status)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid status filter" } });
  }
  if (categoryId && !/^[0-9a-f-]{36}$/i.test(categoryId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid category_id" } });
  }
  if (ingredientId && !/^[0-9a-f-]{36}$/i.test(ingredientId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid ingredient_id" } });
  }
  if (alert && !["high_fc", "high_tc", "unused"].includes(alert)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid alert filter" } });
  }

  const targets = await getTargets(restaurantId);

  const conditions = ["m.restaurant_id = $1"];
  const params = [restaurantId];
  if (type) {
    params.push(type);
    conditions.push(`m.recipe_type = $${params.length}`);
  }
  if (status && status !== "all") {
    params.push(status);
    conditions.push(`m.recipe_status = $${params.length}`);
  } else if (!status) {
    conditions.push(`m.recipe_status = 'active'`);
  }
  if (categoryId) {
    params.push(categoryId);
    conditions.push(`m.category_id = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    conditions.push(`(m.name ILIKE $${params.length} OR COALESCE(m.code,'') ILIKE $${params.length})`);
  }
  if (ingredientId) {
    params.push(ingredientId);
    conditions.push(`EXISTS (SELECT 1 FROM inventory_usage u WHERE u.menu_item_id = m.id AND u.inventory_item_id = $${params.length})`);
  }

  const where = "WHERE " + conditions.join(" AND ");

  // unused detection
  const result = await pool.query(
    `SELECT m.id, m.name, m.name_en, m.code, m.category_id, c.name AS category_name,
            m.recipe_type, m.recipe_status, m.price, m.waste_rate_pct,
            m.extra_labor, m.extra_overhead, m.is_available, m.sort_order,
            COALESCE(v.ingredient_count, 0)::int AS ingredient_count,
            COALESCE(v.food_cost, 0)::numeric AS food_cost,
            COALESCE(v.pack_cost, 0)::numeric AS pack_cost,
            COALESCE(v.ingredient_cost, 0)::numeric AS ingredient_cost,
            COALESCE(v.has_cycle, FALSE) AS has_cycle
       FROM menu_items m
       LEFT JOIN categories c ON c.id = m.category_id
       LEFT JOIN v_menu_item_cost v ON v.menu_item_id = m.id
      ${where}
      ORDER BY m.name`,
    params
  );

  let items = result.rows.map((r) => costRowToRecipe(r, targets));
  if (alert === "high_fc") {
    items = items.filter((i) => i.fc_pct > targets.fc_pct && i.price > 0);
  } else if (alert === "high_tc") {
    items = items.filter((i) => i.tc_pct > targets.tc_pct && i.price > 0);
  } else if (alert === "unused") {
    // mark unused based on sub-recipe references
    const refs = await pool.query(
      `SELECT DISTINCT sub_menu_item_id FROM inventory_usage WHERE restaurant_id = $1 AND sub_menu_item_id IS NOT NULL`,
      [restaurantId]
    );
    const used = new Set(refs.rows.map((r) => r.sub_menu_item_id));
    items = items.filter((i) => !used.has(i.id));
  }

  // attach unused flag
  const refs = await pool.query(
    `SELECT DISTINCT sub_menu_item_id FROM inventory_usage WHERE restaurant_id = $1 AND sub_menu_item_id IS NOT NULL`,
    [restaurantId]
  );
  const usedSet = new Set(refs.rows.map((r) => r.sub_menu_item_id));
  items = items.map((i) => ({ ...i, unused: !usedSet.has(i.id) }));

  const facetRes = await pool.query(
    `SELECT recipe_type, recipe_status, category_id
       FROM menu_items
      WHERE restaurant_id = $1`,
    [restaurantId]
  );
  const facets = {
    type: { sold: 0, prep: 0 },
    status: { active: 0, archived: 0, suspended: 0 },
    categories: {},
  };
  for (const row of facetRes.rows) {
    if (facets.type[row.recipe_type] != null) facets.type[row.recipe_type] += 1;
    if (facets.status[row.recipe_status] != null) facets.status[row.recipe_status] += 1;
    if (row.category_id) facets.categories[row.category_id] = (facets.categories[row.category_id] || 0) + 1;
  }

  res.json({ recipes: items, targets, facets });
}

async function createRecipe(req, res) {
  const restaurantId = req.restaurant_id;
  const body = req.body || {};
  const name = body.name ? String(body.name).trim() : "";
  if (!name) {
    return res.status(400).json({ error: { code: "validation_error", message: "name is required" } });
  }
  const recipeType = body.recipe_type ? String(body.recipe_type).trim() : "sold";
  if (!VALID_RECIPE_TYPES.has(recipeType)) {
    return res.status(400).json({ error: { code: "validation_error", message: "recipe_type must be sold or prep" } });
  }
  const status = body.status ? String(body.status).trim() : "active";
  if (!VALID_RECIPE_STATUSES.has(status)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid status" } });
  }
  const categoryId = body.category_id ? String(body.category_id).trim() : null;
  if (categoryId && !/^[0-9a-f-]{36}$/i.test(categoryId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid category_id" } });
  }
  if (categoryId) {
    const cat = await pool.query(
      "SELECT 1 FROM categories WHERE id = $1 AND restaurant_id = $2 LIMIT 1",
      [categoryId, restaurantId]
    );
    if (cat.rows.length === 0) {
      return res.status(400).json({ error: { code: "validation_error", message: "category not found for this restaurant" } });
    }
  }
  const waste = typeof body.waste_rate_pct === "number" ? body.waste_rate_pct : 0;
  if (waste < 0 || waste > 100) {
    return res.status(400).json({ error: { code: "validation_error", message: "waste_rate_pct must be 0-100" } });
  }
  const price = typeof body.price === "number" ? body.price : (recipeType === "prep" ? 0 : null);
  if (price != null && price < 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "price must be non-negative" } });
  }
  const code = body.code ? String(body.code).trim() : null;
  const extraLabor = typeof body.extra_labor === "number" ? body.extra_labor : 0;
  const extraOverhead = typeof body.extra_overhead === "number" ? body.extra_overhead : 0;

  // Reject duplicate name within the restaurant.
  const dupName = await pool.query(
    `SELECT 1 FROM menu_items WHERE restaurant_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1`,
    [restaurantId, name]
  );
  if (dupName.rows.length) {
    return res.status(409).json({ error: { code: "conflict", message: "a recipe with this name already exists" } });
  }

  try {
    const result = await pool.query(
      `INSERT INTO menu_items
         (restaurant_id, category_id, code, name, name_en, description, price, is_available, is_active,
          waste_rate_pct, extra_labor, extra_overhead, recipe_type, recipe_status, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9,$10,$11,$12,$13,$14)
       RETURNING id, name, name_en, code, category_id, recipe_type, recipe_status, price,
                 waste_rate_pct, extra_labor, extra_overhead, is_available, sort_order`,
      [
        restaurantId,
        categoryId,
        code,
        name,
        body.name_en ? String(body.name_en).trim() : null,
        body.description ? String(body.description).trim() : null,
        price != null ? price : 0,
        body.is_available !== false,
        waste,
        extraLabor,
        extraOverhead,
        recipeType,
        status,
        typeof body.sort_order === "number" ? body.sort_order : 0,
      ]
    );
    res.status(201).json({ recipe: result.rows[0] });
  } catch (err) {
    if (err && err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "recipe code already exists" } });
    }
    handleError(res, err, req);
  }
}

async function getRecipe(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }
  const targets = await getTargets(restaurantId);
  const result = await pool.query(
    `SELECT m.id, m.name, m.name_en, m.code, m.category_id, c.name AS category_name,
            m.recipe_type, m.recipe_status, m.price, m.waste_rate_pct,
            m.extra_labor, m.extra_overhead, m.is_available, m.sort_order,
            COALESCE(v.ingredient_count, 0)::int AS ingredient_count,
            COALESCE(v.food_cost, 0)::numeric AS food_cost,
            COALESCE(v.pack_cost, 0)::numeric AS pack_cost,
            COALESCE(v.ingredient_cost, 0)::numeric AS ingredient_cost,
            COALESCE(v.has_cycle, FALSE) AS has_cycle
       FROM menu_items m
       LEFT JOIN categories c ON c.id = m.category_id
       LEFT JOIN v_menu_item_cost v ON v.menu_item_id = m.id
      WHERE m.id = $1 AND m.restaurant_id = $2`,
    [id, restaurantId]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "recipe not found" } });
  }
  const recipe = costRowToRecipe(result.rows[0], targets);

  // lines
  const lines = await pool.query(
    `SELECT u.id, u.inventory_item_id, u.sub_menu_item_id, u.qty_per_unit, u.group_type,
            i.name AS inventory_name, i.unit,
            sm.name AS sub_recipe_name
       FROM inventory_usage u
       LEFT JOIN inventory_items i ON i.id = u.inventory_item_id
       LEFT JOIN menu_items sm ON sm.id = u.sub_menu_item_id
      WHERE u.menu_item_id = $1 AND u.restaurant_id = $2`,
    [id, restaurantId]
  );
  recipe.lines = lines.rows.map((l) => ({
    id: l.id,
    inventory_item_id: l.inventory_item_id,
    sub_menu_item_id: l.sub_menu_item_id,
    name: l.sub_menu_item_id ? l.sub_recipe_name : l.inventory_name,
    qty_per_unit: Number(l.qty_per_unit),
    unit: l.unit,
    group_type: l.group_type,
  }));

  // used in
  const usedIn = await pool.query(
    `SELECT DISTINCT m.id, m.name
       FROM inventory_usage u
       JOIN menu_items m ON m.id = u.menu_item_id
      WHERE u.sub_menu_item_id = $1 AND u.restaurant_id = $2`,
    [id, restaurantId]
  );
  recipe.used_in = usedIn.rows;

  res.json({ recipe, targets });
}

async function updateRecipe(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }
  const body = req.body || {};
  const sets = [];
  const params = [];
  if (body.name !== undefined) {
    if (!String(body.name).trim()) {
      return res.status(400).json({ error: { code: "validation_error", message: "name is required" } });
    }
    const newName = String(body.name).trim();
    const dup = await pool.query(
      `SELECT 1 FROM menu_items WHERE restaurant_id = $1 AND LOWER(name) = LOWER($2) AND id <> $3 LIMIT 1`,
      [restaurantId, newName, id]
    );
    if (dup.rows.length) {
      return res.status(409).json({ error: { code: "conflict", message: "a recipe with this name already exists" } });
    }
    params.push(newName);
    sets.push(`name = $${params.length}`);
  }
  if (body.name_en !== undefined) {
    params.push(body.name_en ? String(body.name_en).trim() : null);
    sets.push(`name_en = $${params.length}`);
  }
  if (body.code !== undefined) {
    params.push(body.code ? String(body.code).trim() : null);
    sets.push(`code = $${params.length}`);
  }
  if (body.category_id !== undefined) {
    const cid = body.category_id ? String(body.category_id).trim() : null;
    if (cid && !/^[0-9a-f-]{36}$/i.test(cid)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid category_id" } });
    }
    if (cid) {
      const cat = await pool.query(
        "SELECT 1 FROM categories WHERE id = $1 AND restaurant_id = $2 LIMIT 1",
        [cid, restaurantId]
      );
      if (cat.rows.length === 0) {
        return res.status(400).json({ error: { code: "validation_error", message: "category not found for this restaurant" } });
      }
    }
    params.push(cid);
    sets.push(`category_id = $${params.length}`);
  }
  if (body.recipe_type !== undefined) {
    const rt = String(body.recipe_type).trim();
    if (!VALID_RECIPE_TYPES.has(rt)) {
      return res.status(400).json({ error: { code: "validation_error", message: "recipe_type must be sold or prep" } });
    }
    params.push(rt);
    sets.push(`recipe_type = $${params.length}`);
  }
  if (body.status !== undefined) {
    const st = String(body.status).trim();
    if (!VALID_RECIPE_STATUSES.has(st)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid status" } });
    }
    if (st === "suspended" || st === "archived") {
      const used = await pool.query(
        `SELECT COUNT(*)::int AS c
           FROM inventory_usage u
           JOIN menu_items m ON m.id = u.menu_item_id
          WHERE u.sub_menu_item_id = $1
            AND u.restaurant_id = $2
            AND m.recipe_status = 'active'`,
        [id, restaurantId]
      );
      if (used.rows[0].c > 0) {
        return res.status(409).json({ error: { code: "conflict", message: "cannot archive a recipe used in an active recipe" } });
      }
    }
    params.push(st);
    sets.push(`recipe_status = $${params.length}`);
  }
  if (body.price !== undefined) {
    const p = body.price == null ? 0 : Number(body.price);
    if (!Number.isFinite(p) || p < 0) {
      return res.status(400).json({ error: { code: "validation_error", message: "price must be non-negative" } });
    }
    params.push(p);
    sets.push(`price = $${params.length}`);
  }
  if (body.waste_rate_pct !== undefined) {
    const w = Number(body.waste_rate_pct);
    if (!Number.isFinite(w) || w < 0 || w > 100) {
      return res.status(400).json({ error: { code: "validation_error", message: "waste_rate_pct must be 0-100" } });
    }
    params.push(w);
    sets.push(`waste_rate_pct = $${params.length}`);
  }
  if (body.extra_labor !== undefined) {
    const v = Number(body.extra_labor);
    if (!Number.isFinite(v) || v < 0) {
      return res.status(400).json({ error: { code: "validation_error", message: "extra_labor must be non-negative" } });
    }
    params.push(v);
    sets.push(`extra_labor = $${params.length}`);
  }
  if (body.extra_overhead !== undefined) {
    const v = Number(body.extra_overhead);
    if (!Number.isFinite(v) || v < 0) {
      return res.status(400).json({ error: { code: "validation_error", message: "extra_overhead must be non-negative" } });
    }
    params.push(v);
    sets.push(`extra_overhead = $${params.length}`);
  }
  if (body.is_available !== undefined) {
    params.push(Boolean(body.is_available));
    sets.push(`is_available = $${params.length}`);
  }
  if (body.sort_order !== undefined) {
    params.push(typeof body.sort_order === "number" ? body.sort_order : 0);
    sets.push(`sort_order = $${params.length}`);
  }
  if (body.description !== undefined) {
    params.push(body.description ? String(body.description).trim() : null);
    sets.push(`description = $${params.length}`);
  }

  if (sets.length === 0) {
    return res.json({ ok: true });
  }
  params.push(id, restaurantId);
  try {
    const result = await pool.query(
      `UPDATE menu_items SET ${sets.join(", ")}, updated_at = now()
        WHERE id = $${params.length - 1} AND restaurant_id = $${params.length}
        RETURNING id`,
      params
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "recipe not found" } });
    }
    res.json({ ok: true });
  } catch (err) {
    if (err && err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "recipe code already exists" } });
    }
    handleError(res, err, req);
  }
}

async function deleteRecipe(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }
  // block if used as sub-recipe
  const used = await pool.query(
    `SELECT COUNT(*)::int AS c FROM inventory_usage WHERE sub_menu_item_id = $1 AND restaurant_id = $2`,
    [id, restaurantId]
  );
  if (used.rows[0].c > 0) {
    return res.status(409).json({ error: { code: "conflict", message: "recipe is used in other recipes" } });
  }
  try {
    const result = await pool.query(
      `UPDATE menu_items SET recipe_status = 'archived', is_active = FALSE, updated_at = now()
        WHERE id = $1 AND restaurant_id = $2 RETURNING id`,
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

async function exportRecipePdf(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }
  try {
    const targets = await getTargets(restaurantId);
    const result = await pool.query(
      `SELECT m.id, m.name, m.name_en, m.code, m.category_id, c.name AS category_name,
              m.recipe_type, m.recipe_status, m.price, m.waste_rate_pct,
              m.extra_labor, m.extra_overhead, m.is_available, m.sort_order,
              COALESCE(v.ingredient_count, 0)::int AS ingredient_count,
              COALESCE(v.food_cost, 0)::numeric AS food_cost,
              COALESCE(v.pack_cost, 0)::numeric AS pack_cost,
              COALESCE(v.ingredient_cost, 0)::numeric AS ingredient_cost,
              COALESCE(v.has_cycle, FALSE) AS has_cycle
         FROM menu_items m
         LEFT JOIN categories c ON c.id = m.category_id
         LEFT JOIN v_menu_item_cost v ON v.menu_item_id = m.id
        WHERE m.id = $1 AND m.restaurant_id = $2`,
      [id, restaurantId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "recipe not found" } });
    }
    const recipe = costRowToRecipe(result.rows[0], targets);
    const lines = await pool.query(
      `SELECT u.id, u.qty_per_unit, u.group_type,
              i.name AS inventory_name, i.unit,
              sm.name AS sub_recipe_name
         FROM inventory_usage u
         LEFT JOIN inventory_items i ON i.id = u.inventory_item_id
         LEFT JOIN menu_items sm ON sm.id = u.sub_menu_item_id
        WHERE u.menu_item_id = $1 AND u.restaurant_id = $2`,
      [id, restaurantId]
    );
    const usedIn = await pool.query(
      `SELECT DISTINCT m.name
         FROM inventory_usage u
         JOIN menu_items m ON m.id = u.menu_item_id
        WHERE u.sub_menu_item_id = $1 AND u.restaurant_id = $2`,
      [id, restaurantId]
    );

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
    doc.text(`Type: ${recipe.recipe_type === "prep" ? "Prep" : "Sold"}  |  Status: ${recipe.status || "active"}`);
    if (recipe.category_name) doc.text(`Category: ${recipe.category_name}`);
    doc.moveDown(0.6);

    doc.font("RecipeBold").fontSize(11).text("Costing");
    doc.font("RecipeRegular").fontSize(10);
    doc.text(`Selling price: ${recipe.price.toFixed(2)}`);
    doc.text(`Food cost: ${recipe.food_cost.toFixed(2)}`);
    doc.text(`Packaging cost: ${recipe.pack_cost.toFixed(2)}`);
    doc.text(`Waste and extras: ${(recipe.extras + recipe.ingredient_cost * recipe.waste_rate_pct / 100).toFixed(2)}`);
    doc.text(`Total cost: ${recipe.computed_cost.toFixed(2)}`);
    doc.text(`Food Cost %: ${recipe.fc_pct.toFixed(2)}% (target ${targets.fc_pct}%)`);
    doc.text(`Total Cost %: ${recipe.tc_pct.toFixed(2)}% (target ${targets.tc_pct}%)`);
    doc.text(`Margin: ${recipe.margin.toFixed(2)}`);
    if (recipe.suggested_price_fc != null) doc.text(`Suggested price (FC): ${recipe.suggested_price_fc.toFixed(2)}`);
    if (recipe.suggested_price_tc != null) doc.text(`Suggested price (TC): ${recipe.suggested_price_tc.toFixed(2)}`);
    doc.moveDown(0.8);

    doc.font("RecipeBold").fontSize(11).text("Ingredients");
    doc.font("RecipeRegular").fontSize(9);
    if (lines.rows.length === 0) {
      doc.text("No ingredients");
    } else {
      for (const line of lines.rows) {
        const name = line.sub_recipe_name || line.inventory_name || "";
        const qty = Number(line.qty_per_unit || 0);
        doc.text(`- ${name}: ${qty} ${line.unit || ""} (${line.group_type || "food"})`);
      }
    }
    doc.moveDown(0.8);
    doc.font("RecipeBold").fontSize(11).text("Used in");
    doc.font("RecipeRegular").fontSize(9);
    doc.text(usedIn.rows.length ? usedIn.rows.map((r) => r.name).join(", ") : "Not used in other recipes");
    doc.end();
  } catch (err) {
    handleError(res, err, req);
  }
}

async function getRecipeCost(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }
  const targets = await getTargets(restaurantId);
  const result = await pool.query(
    `SELECT m.id, m.name, m.price, m.waste_rate_pct, m.extra_labor, m.extra_overhead,
            COALESCE(v.ingredient_count, 0)::int AS ingredient_count,
            COALESCE(v.food_cost, 0)::numeric AS food_cost,
            COALESCE(v.pack_cost, 0)::numeric AS pack_cost,
            COALESCE(v.ingredient_cost, 0)::numeric AS ingredient_cost,
            COALESCE(v.has_cycle, FALSE) AS has_cycle
       FROM menu_items m
       LEFT JOIN v_menu_item_cost v ON v.menu_item_id = m.id
      WHERE m.id = $1 AND m.restaurant_id = $2`,
    [id, restaurantId]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "recipe not found" } });
  }
  const r = result.rows[0];
  const cost = costRowToRecipe(r, targets);
  // lines
  const lines = await pool.query(
    `SELECT u.id, u.inventory_item_id, u.sub_menu_item_id, u.qty_per_unit, u.group_type,
            i.name AS inventory_name, i.unit,
            sm.name AS sub_recipe_name
       FROM inventory_usage u
       LEFT JOIN inventory_items i ON i.id = u.inventory_item_id
       LEFT JOIN menu_items sm ON sm.id = u.sub_menu_item_id
      WHERE u.menu_item_id = $1 AND u.restaurant_id = $2`,
    [id, restaurantId]
  );
  cost.lines = lines.rows.map((l) => ({
    id: l.id,
    inventory_item_id: l.inventory_item_id,
    sub_menu_item_id: l.sub_menu_item_id,
    name: l.sub_menu_item_id ? l.sub_recipe_name : l.inventory_name,
    qty_per_unit: Number(l.qty_per_unit),
    unit: l.unit,
    group_type: l.group_type,
  }));
  res.json({ cost, targets });
}

async function updateRecipeTargets(req, res) {
  const restaurantId = req.restaurant_id;
  const body = req.body || {};
  const fc = body.fc_pct != null ? Number(body.fc_pct) : null;
  const tc = body.tc_pct != null ? Number(body.tc_pct) : null;
  if (fc != null && (!Number.isFinite(fc) || fc <= 0 || fc > 100)) {
    return res.status(400).json({ error: { code: "validation_error", message: "fc_pct must be 1-100" } });
  }
  if (tc != null && (!Number.isFinite(tc) || tc <= 0 || tc > 100)) {
    return res.status(400).json({ error: { code: "validation_error", message: "tc_pct must be 1-100" } });
  }
  try {
    const current = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [restaurantId]);
    const settings = (current.rows[0] && current.rows[0].settings) || {};
    const existing = settings.recipe_targets || {};
    settings.recipe_targets = {
      fc_pct: fc != null ? fc : existing.fc_pct || 30,
      tc_pct: tc != null ? tc : existing.tc_pct || 35,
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

async function getRecipeTargets(req, res) {
  const restaurantId = req.restaurant_id;
  try {
    const r = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [restaurantId]);
    const s = (r.rows[0] && r.rows[0].settings) || {};
    const t = s.recipe_targets || {};
    res.json({ targets: { fc_pct: Number(t.fc_pct) || 30, tc_pct: Number(t.tc_pct) || 35 } });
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
};
