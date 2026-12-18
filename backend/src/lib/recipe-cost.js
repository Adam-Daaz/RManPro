"use strict";

/**
 * Recipe cost engine.
 *
 * Pure functions: takes recipes, their lines, raw materials and targets, and
 * returns the full cost breakdown for every recipe. Prices are read from the
 * materials on every call, so a changed material price updates every recipe
 * that uses it (directly or through sub-recipes) with no stored cost.
 *
 * Formulas (per the Recipes page specification):
 *   ap_qty      = ep_qty / (yield_pct / 100)
 *   ep_price    = (unit_cost / conversion_factor) / (yield_pct / 100)
 *   line_cost   = ep_qty * ep_price
 *   food        = material food lines + sub-recipe lines (qty * child portion)
 *   waste       = food * waste_rate_pct / 100   (0 for basic prep)
 *   batch       = food + packaging + waste + extras
 *   portions    = count: servings_per_batch
 *                 weight/volume: output_qty / portion_size
 *                 basic prep: output_qty (cost is per 1 g/ml)
 *   portion_cost = batch / portions
 *   fc_pct      = (food / portions) / price * 100
 *   tc_pct      = portion_cost / price * 100
 *   margin      = price - portion_cost
 *   ideal_price = (food / portions) / (fc_target / 100)
 *   suggested   = round5(max(portion_cost / pricing_constant, price))
 */

const DEFAULT_TARGETS = { fc_pct: 30, tc_pct: 35, pricing_constant: 0.4 };

function positive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function normalizeTargets(raw) {
  const t = raw || {};
  return {
    fc_pct: positive(t.fc_pct, DEFAULT_TARGETS.fc_pct),
    tc_pct: positive(t.tc_pct, DEFAULT_TARGETS.tc_pct),
    pricing_constant: positive(t.pricing_constant, DEFAULT_TARGETS.pricing_constant),
  };
}

function round(value, digits = 4) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  const f = 10 ** digits;
  const r = Math.round((Number(value) + Number.EPSILON) * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function roundToNearest5(value) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  return Math.round(Number(value) / 5) * 5;
}

function materialCost(material, qty) {
  const unitCost = Number(material.unit_cost || 0);
  const conversion = positive(material.conversion_factor, 1);
  const yieldFactor = positive(Number(material.yield_pct) / 100, 1);
  const apPrice = unitCost / conversion;
  const epPrice = apPrice / yieldFactor;
  const apQty = qty / yieldFactor;
  return {
    ap_price: apPrice,
    ep_price: epPrice,
    ap_qty: apQty,
    ep_qty: qty,
    line_cost: qty * epPrice,
  };
}

/**
 * Number of portions (or output units for basic prep) in one batch of a
 * recipe. Same rules as computeAll; null when the output is incomplete.
 */
function recipePortions(raw) {
  if (!raw) return null;
  const kind = raw.kind || "dish";
  if (kind === "basic_prep") {
    return Number(raw.output_qty) > 0 ? Number(raw.output_qty) : null;
  }
  if (raw.portion_mode === "weight" || raw.portion_mode === "volume") {
    const out = Number(raw.output_qty);
    const size = Number(raw.portion_size);
    return out > 0 && size > 0 ? out / size : null;
  }
  const servings = Number(raw.servings_per_batch);
  return servings > 0 ? servings : null;
}

/**
 * Flatten a recipe (and its sub-recipes) to raw material quantities in the
 * material's usage unit. One Map entry per material, quantity summed. Used
 * for stock deduction (inventory_usage) and the purchase plan.
 */
function flattenRecipeMaterials(recipes, lines, recipeId) {
  const recipeById = new Map((recipes || []).map((r) => [r.id, r]));
  const linesByRecipe = new Map();
  for (const line of lines || []) {
    if (!linesByRecipe.has(line.recipe_id)) linesByRecipe.set(line.recipe_id, []);
    linesByRecipe.get(line.recipe_id).push(line);
  }
  const memo = new Map();
  const visiting = new Set();

  function walk(id) {
    if (visiting.has(id)) return new Map();
    if (memo.has(id)) return memo.get(id);
    visiting.add(id);
    const totals = new Map();
    for (const line of linesByRecipe.get(id) || []) {
      const qty = Number(line.qty || 0);
      if (!(qty > 0)) continue;
      if (line.material_id) {
        totals.set(line.material_id, (totals.get(line.material_id) || 0) + qty);
      } else if (line.sub_recipe_id) {
        const childRaw = recipeById.get(line.sub_recipe_id);
        if (!childRaw) continue;
        const portions = recipePortions(childRaw);
        if (!(portions > 0)) continue;
        const child = walk(line.sub_recipe_id);
        const scale = qty / portions;
        for (const [materialId, childQty] of child) {
          totals.set(materialId, (totals.get(materialId) || 0) + childQty * scale);
        }
      }
    }
    visiting.delete(id);
    memo.set(id, totals);
    return totals;
  }

  return walk(recipeId);
}

/**
 * @param {object} input
 * @param {Array} input.recipes  raw recipe rows (id, name, price, kind, ...)
 * @param {Array} input.lines    raw recipe_lines rows
 * @param {Map|Array} input.materials inventory_items rows by id
 * @param {object} input.targets global { fc_pct, tc_pct, pricing_constant }
 * @returns {{ items: Array, byId: Map, targets: object }}
 */
function computeAll(input) {
  const targets = normalizeTargets(input.targets);
  const recipes = Array.isArray(input.recipes) ? input.recipes : [];
  const lines = Array.isArray(input.lines) ? input.lines : [];
  const materialById = input.materials instanceof Map
    ? input.materials
    : new Map((input.materials || []).map((m) => [m.id, m]));

  const recipeById = new Map(recipes.map((r) => [r.id, r]));
  const linesByRecipe = new Map();
  for (const line of lines) {
    if (!linesByRecipe.has(line.recipe_id)) linesByRecipe.set(line.recipe_id, []);
    linesByRecipe.get(line.recipe_id).push(line);
  }
  for (const list of linesByRecipe.values()) {
    list.sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
  }

  // used-in map: child id -> parent recipe ids
  const usedBy = new Map();
  for (const line of lines) {
    if (!line.sub_recipe_id) continue;
    if (!usedBy.has(line.sub_recipe_id)) usedBy.set(line.sub_recipe_id, []);
    usedBy.get(line.sub_recipe_id).push(line.recipe_id);
  }

  const memo = new Map();
  const visiting = new Set();

  function computeOne(id) {
    if (visiting.has(id)) return { __cycle: true };
    if (memo.has(id)) return memo.get(id);
    const raw = recipeById.get(id);
    if (!raw) return null;

    visiting.add(id);
    const errors = [];
    const rawLines = linesByRecipe.get(id) || [];
    const lineResults = [];

    for (const line of rawLines) {
      const qty = Number(line.qty || 0);
      const group = line.sub_recipe_id ? "food" : (line.group_type === "pack" ? "pack" : "food");
      if (line.sub_recipe_id) {
        const childRaw = recipeById.get(line.sub_recipe_id);
        if (!childRaw) {
          errors.push("missing_sub_recipe");
          lineResults.push({ ...line, qty, group_type: group, line_cost: 0, error: "missing_sub_recipe" });
          continue;
        }
        const child = computeOne(line.sub_recipe_id);
        if (!child || child.__cycle) {
          errors.push("cycle");
          lineResults.push({ ...line, qty, group_type: group, line_cost: 0, error: "cycle" });
          continue;
        }
        if (child.has_error) errors.push(...child.errors);
        if (child.portion_cost == null) errors.push("sub_recipe_without_portions");
        const lineCost = qty * Number(child.portion_cost || 0);
        lineResults.push({
          ...line,
          qty,
          group_type: group,
          unit: child.kind === "basic_prep" ? child.output_unit : "portion",
          child_portion_cost: child.portion_cost,
          child_kind: child.kind,
          line_cost: lineCost,
          error: child.has_error ? "sub_recipe_error" : null,
        });
      } else {
        const material = line.material_id ? materialById.get(line.material_id) : null;
        if (!material) {
          errors.push("missing_material");
          lineResults.push({ ...line, qty, group_type: group, line_cost: 0, error: "missing_material" });
          continue;
        }
        const mc = materialCost(material, qty);
        lineResults.push({
          ...line,
          qty,
          group_type: group,
          unit: material.unit,
          ap_price: round(mc.ap_price, 6),
          ep_price: round(mc.ep_price, 6),
          ap_qty: round(mc.ap_qty, 6),
          ep_qty: round(mc.ep_qty, 6),
          yield_pct: Number(material.yield_pct || 100),
          line_cost: mc.line_cost,
          error: null,
        });
      }
    }

    const foodCost = lineResults
      .filter((l) => l.group_type === "food")
      .reduce((sum, l) => sum + Number(l.line_cost || 0), 0);
    const packagingCost = lineResults
      .filter((l) => l.group_type === "pack")
      .reduce((sum, l) => sum + Number(l.line_cost || 0), 0);

    const kind = raw.kind || "dish";
    const wastePct = Number(raw.waste_rate_pct || 0);
    const wasteCost = kind === "basic_prep" ? 0 : foodCost * (wastePct / 100);
    const extraLabor = Number(raw.extra_labor || 0);
    const extraPackaging = Number(raw.extra_packaging || 0);
    const extraOverhead = Number(raw.extra_overhead || 0);
    const extrasCost = extraLabor + extraPackaging + extraOverhead;
    const batchCost = foodCost + packagingCost + wasteCost + extrasCost;

    let portions = null;
    if (kind === "basic_prep") {
      portions = Number(raw.output_qty) > 0 ? Number(raw.output_qty) : null;
    } else if (raw.portion_mode === "weight" || raw.portion_mode === "volume") {
      portions =
        Number(raw.output_qty) > 0 && Number(raw.portion_size) > 0
          ? Number(raw.output_qty) / Number(raw.portion_size)
          : null;
    } else {
      portions = Number(raw.servings_per_batch) > 0 ? Number(raw.servings_per_batch) : null;
    }

    const portionCost = portions != null ? batchCost / portions : null;
    const price = Number(raw.price || 0);
    const fcTarget = positive(raw.fc_target, targets.fc_pct);
    const tcTarget = positive(raw.tc_target, targets.tc_pct);

    const hasError = errors.length > 0;
    const uniqueErrors = Array.from(new Set(errors));

    const foodPerPortion = portions != null ? foodCost / portions : null;
    const fcPct = price > 0 && foodPerPortion != null ? (foodPerPortion / price) * 100 : null;
    const tcPct = price > 0 && portionCost != null ? (portionCost / price) * 100 : null;
    const margin = price > 0 && portionCost != null ? price - portionCost : null;
    const idealPrice =
      !hasError && kind !== "basic_prep" && foodPerPortion != null
        ? foodPerPortion / (fcTarget / 100)
        : null;
    const suggestedPrice =
      portionCost != null
        ? roundToNearest5(Math.max(portionCost / targets.pricing_constant, price))
        : null;
    const costPer100 =
      kind === "basic_prep" && outputQty(raw) != null ? batchCost / outputQty(raw) * 100 : null;

    const usedInIds = usedBy.get(id) || [];
    const currentCategory = raw.category || {};
    const isSellableDish =
      kind === "dish" && raw.sold_standalone !== false && currentCategory.is_sellable !== false;

    const alerts = [];
    if (hasError) {
      alerts.push({ code: "cost_error", severity: "red", label: "خطأ في حساب التكلفة" });
    }
    if (fcPct != null && fcPct > fcTarget) {
      alerts.push({ code: "high_fc", severity: "red", label: "Food Cost أعلى من الهدف" });
    }
    if (tcPct != null && tcPct > tcTarget) {
      alerts.push({ code: "high_tc", severity: "red", label: "التكلفة الإجمالية أعلى من الهدف" });
    }
    if (isSellableDish && !(price > 0)) {
      alerts.push({ code: "no_price", severity: "amber", label: "لا يوجد سعر بيع" });
    }
    if (raw.fc_target == null && targets.fc_pct == null) {
      alerts.push({ code: "no_target", severity: "amber", label: "لا يوجد هدف تكلفة" });
    }
    if (
      (kind === "basic_prep" && !(Number(raw.output_qty) > 0)) ||
      (kind !== "basic_prep" &&
        (raw.portion_mode === "weight" || raw.portion_mode === "volume") &&
        !(Number(raw.output_qty) > 0 && Number(raw.portion_size) > 0)) ||
      (kind !== "basic_prep" &&
        (raw.portion_mode === "count" || !raw.portion_mode) &&
        !(Number(raw.servings_per_batch) > 0))
    ) {
      alerts.push({ code: "estimated_output", severity: "amber", label: "الناتج/الحصة غير مكتمل" });
    }
    if (kind !== "dish" && usedInIds.length === 0) {
      alerts.push({ code: "unused", severity: "amber", label: "غير مستخدمة في وصفة" });
    }

    const result = {
      ...raw,
      kind,
      portion_mode: raw.portion_mode || "count",
      price,
      waste_rate_pct: wastePct,
      extra_labor: extraLabor,
      extra_packaging: extraPackaging,
      extra_overhead: extraOverhead,
      lines: lineResults,
      ingredient_count: lineResults.length,
      food_cost: round(foodCost, 4),
      packaging_cost: round(packagingCost, 4),
      pack_cost: round(packagingCost, 4),
      waste_cost: round(wasteCost, 4),
      extras_cost: round(extrasCost, 4),
      extras: round(extrasCost, 4),
      batch_cost: round(batchCost, 4),
      portions: round(portions, 4),
      portion_cost: round(portionCost, 4),
      computed_cost: round(portionCost, 4),
      fc_target: Number(raw.fc_target) > 0 ? Number(raw.fc_target) : targets.fc_pct,
      tc_target: Number(raw.tc_target) > 0 ? Number(raw.tc_target) : targets.tc_pct,
      fc_pct: round(fcPct, 4),
      tc_pct: round(tcPct, 4),
      margin: round(margin, 4),
      ideal_price: round(idealPrice, 4),
      suggested_price_fc: round(idealPrice, 4),
      suggested_price: suggestedPrice,
      suggested_price_tc: null,
      cost_per_100: round(costPer100, 4),
      has_error: hasError,
      errors: uniqueErrors,
      has_cycle: uniqueErrors.includes("cycle"),
      alerts,
      used_in_ids: usedInIds,
      used_in_count: usedInIds.length,
      unused: usedInIds.length === 0,
      calculated_at: new Date().toISOString(),
    };
    visiting.delete(id);
    memo.set(id, result);
    return result;
  }

  function outputQty(raw) {
    const n = Number(raw.output_qty);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  const items = recipes.map((r) => computeOne(r.id)).filter(Boolean);
  // Late-bind names of parents for display.
  for (const item of items) {
    item.used_in = (item.used_in_ids || [])
      .map((pid) => recipeById.get(pid))
      .filter(Boolean)
      .map((p) => ({ id: p.id, name: p.name }));
  }
  return { items, byId: memo, targets };
}

module.exports = {
  DEFAULT_TARGETS,
  normalizeTargets,
  round,
  roundToNearest5,
  materialCost,
  recipePortions,
  flattenRecipeMaterials,
  computeAll,
};
