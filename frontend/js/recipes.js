"use strict";

const AdminUI = window.AdminUI;
const $ = (id) => document.getElementById(id);

let recipes = [];
let categories = [];
let options = { materials: [], recipes: [] };
let targets = { fc_pct: 30, tc_pct: 35, pricing_constant: 0.4 };
let facets = null;
let lastTotal = 0;
let viewMode = "table";
let expanded = new Set();
let editingId = null;
let formLines = [];
let lineKey = 1;
let importCsv = "";
let allCategories = [];
let menuItems = [];
const historyCache = {};

const KIND_LABEL_KEYS = { dish: "js_profile_dish", prep: "js_profile_prep", basic_prep: "js_profile_basic" };
const STATUS_LABEL_KEYS = { active: "js_profile_active", paused: "js_profile_paused", archived: "js_profile_archived" };
const MENU_CLASS_LABEL_KEYS = { star: "js_star", plowhorse: "js_plowhorse", puzzle: "js_puzzle", dog: "js_dog", none: "js_none" };
const MENU_REC_LABEL_KEYS = {
  keep: "js_rec_keep",
  raise_price_or_cut_cost: "js_rec_raise",
  promote: "js_rec_promote",
  remove_or_rework: "js_rec_remove",
  no_sales: "js_rec_no_sales",
  unlinked: "js_rec_unlinked",
};
const ALERT_KEYS = {
  cost_error: "rp_alert_cost_error",
  high_fc: "rp_alert_fc",
  high_tc: "rp_alert_tc",
  no_price: "rp_alert_no_price",
  estimated_output: "rp_alert_estimated",
  unused: "rp_alert_unused",
};
const kindLabel = (kind) => (KIND_LABEL_KEYS[kind] ? t(KIND_LABEL_KEYS[kind]) : kind);
const recipeStatusLabel = (status) => (STATUS_LABEL_KEYS[status] ? t(STATUS_LABEL_KEYS[status]) : status);
const menuClassLabel = (cls) => (MENU_CLASS_LABEL_KEYS[cls] ? t(MENU_CLASS_LABEL_KEYS[cls]) : cls);
const menuRecLabel = (rec) => (MENU_REC_LABEL_KEYS[rec] ? t(MENU_REC_LABEL_KEYS[rec]) : rec || "—");

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function updateCurrencyLabels() {
  const code = window.RManI18n && typeof window.RManI18n.getCurrency === "function" ? window.RManI18n.getCurrency() : "SAR";
  document.querySelectorAll(".cur-code").forEach((el) => {
    el.textContent = code;
  });
}

function money(value) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  if (window.AdminUI && typeof window.AdminUI.formatMoney === "function") {
    return window.AdminUI.formatMoney(Number(value));
  }
  return Number(value).toFixed(2);
}

function fmt2(value) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  return Number(value).toFixed(2);
}

function pct(value) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  return Number(value).toFixed(2) + "%";
}

function num(value) {
  if (value == null || value === "") return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return String(Math.round(n * 1000) / 1000);
}

function showMsg(text, kind) {
  const el = $("msg");
  if (!el) return;
  el.textContent = text;
  el.className = "alert show " + (kind === "error" ? "alert-error" : "alert-success");
  clearTimeout(showMsg.timer);
  showMsg.timer = setTimeout(() => (el.className = "alert"), 3500);
}

function categoryById(id) {
  return categories.find((c) => c.id === id) || null;
}

function materialById(id) {
  return (options.materials || []).find((m) => m.id === id) || null;
}

function subRecipeById(id) {
  return (options.recipes || []).find((r) => r.id === id) || null;
}

function lineCostFor(line) {
  const qty = Number(line.qty || 0);
  if (line.sub_recipe_id) {
    const child = subRecipeById(line.sub_recipe_id);
    return child && child.portion_cost != null ? qty * Number(child.portion_cost) : null;
  }
  const mat = materialById(line.material_id);
  if (!mat) return null;
  const conv = Number(mat.conversion_factor) > 0 ? Number(mat.conversion_factor) : 1;
  const y = Number(mat.yield_pct) > 0 ? Number(mat.yield_pct) : 100;
  const ap = Number(mat.unit_cost || 0) / conv;
  return qty * (ap / (y / 100));
}

function outputSummary(r) {
  if (r.kind === "basic_prep") {
    return t("js_output", { qty: num(r.output_qty), unit: r.output_unit || "g" });
  }
  if (r.portion_mode === "weight" || r.portion_mode === "volume") {
    return t("js_output_portion", {
      qty: num(r.output_qty),
      unit: r.output_unit || "g",
      portion: num(r.portion_size),
    });
  }
  return t("js_portions", { count: num(r.servings_per_batch) });
}

function alertsHtml(r) {
  if (!r.alerts || !r.alerts.length) return "";
  return r.alerts
    .map((a) => {
      const label = ALERT_KEYS[a.code] ? t(ALERT_KEYS[a.code]) : a.label;
      return `<span class="chip ${a.severity === "red" ? "chip-red" : "chip-amber"}">${escapeHtml(label)}</span>`;
    })
    .join(" ");
}

function alertDot(r) {
  const list = r.alerts || [];
  if (list.some((a) => a.severity === "red")) return `<span class="dot dot-red" title="${escapeHtml(t("js_red_alert"))}" aria-label="${escapeHtml(t("js_red_alert"))}"></span>`;
  if (list.some((a) => a.severity === "amber")) return `<span class="dot dot-amber" title="${escapeHtml(t("js_needs_review"))}" aria-label="${escapeHtml(t("js_needs_review"))}"></span>`;
  return "";
}

// ---------------------------------------------------------------------------
// Load data

async function loadTargets() {
  const res = await AdminUI.api("GET", "/api/recipes/targets");
  if (res.ok && res.data && res.data.targets) {
    targets = res.data.targets;
    const f = $("targetsForm");
    if (f && f.elements) {
      const setv = (name, v) => {
        const el = f.elements.namedItem(name);
        if (el) el.value = v == null ? "" : v;
      };
      setv("fc_pct", targets.fc_pct);
      setv("tc_pct", targets.tc_pct);
      setv("pricing_constant", targets.pricing_constant == null ? 0.4 : targets.pricing_constant);
    }
    updateTargetHeaders();
  }
}

function updateTargetHeaders() {
  if ($("thFcTarget")) $("thFcTarget").textContent = t("js_target", { value: num(targets.fc_pct) });
  if ($("thTcTarget")) $("thTcTarget").textContent = t("js_target", { value: num(targets.tc_pct) });
}

async function loadOptions() {
  const res = await AdminUI.api("GET", "/api/recipes/options");
  if (!res.ok || !res.data) return;
  options = {
    materials: res.data.materials || [],
    recipes: res.data.recipes || [],
  };
  menuItems = Array.isArray(res.data.menu_items) ? res.data.menu_items : [];
  if (Array.isArray(res.data.categories)) {
    categories = res.data.categories;
  }
  if (res.data.targets) {
    targets = res.data.targets;
    updateTargetHeaders();
  }
  renderCategoryOptions();
  renderIngredientOptions();
  renderFormCategoryOptions();
  renderFormMenuItemOptions();
}

function renderFormMenuItemOptions() {
  const sel = $("formMenuItem");
  if (!sel) return;
  const current = sel.value;
  sel.innerHTML =
    `<option value="">${escapeHtml(t("rp_no_link"))}</option>` +
    menuItems
      .map((mi) => {
        const taken = mi.linked_recipe_id && mi.linked_recipe_id !== editingId;
        const suffix = taken ? escapeHtml(t("js_linked_to", { name: mi.linked_recipe_name || "" })) : "";
        return `<option value="${escapeHtml(mi.id)}">${escapeHtml(mi.name)} — ${fmt2(mi.price)}${suffix}</option>`;
      })
      .join("");
  if (current && Array.from(sel.options).some((o) => o.value === current)) sel.value = current;
}

function renderCategoryOptions() {
  if (!categories.length && Array.isArray(options.categories)) categories = options.categories;
  const counts = (facets && facets.categories) || {};
  const current = $("fCategory").value;
  $("fCategory").innerHTML =
    `<option value="">${escapeHtml(t("all"))}</option>` +
    categories
      .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)} (${counts[c.id] || 0})</option>`)
      .join("");
  $("fCategory").value = current;
}

function renderIngredientOptions() {
  const current = $("fIngredient").value;
  const counts = (facets && facets.materials) || {};
  $("fIngredient").innerHTML =
    `<option value="">${escapeHtml(t("all"))}</option>` +
    (options.materials || [])
      .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} (${counts[m.id] || 0})</option>`)
      .join("");
  $("fIngredient").value = current;
}

function renderFormCategoryOptions() {
  const sel = $("formCategory");
  if (!sel) return;
  const current = sel.value;
  sel.innerHTML = categories
    .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)} — ${escapeHtml(kindLabel(c.kind))}</option>`)
    .join("");
  if (current && categories.some((c) => c.id === current)) sel.value = current;
  syncFormKind();
}

function filterQuery() {
  const params = new URLSearchParams();
  const q = $("fSearch").value.trim();
  if (q) params.set("q", q);
  if ($("fCategory").value) params.set("category_id", $("fCategory").value);
  if ($("fKind").value) params.set("kind", $("fKind").value);
  if ($("fStatus").value) params.set("status", $("fStatus").value);
  if ($("fAlert").value) params.set("alert", $("fAlert").value);
  if ($("fIngredient").value) params.set("ingredient_id", $("fIngredient").value);
  if ($("fSort").value) params.set("sort", $("fSort").value);
  return params;
}

function updateFilterBadge() {
  let n = 0;
  if ($("fSearch").value.trim()) n += 1;
  if ($("fCategory").value) n += 1;
  if ($("fKind").value) n += 1;
  if ($("fStatus").value) n += 1;
  if ($("fAlert").value) n += 1;
  if ($("fIngredient").value) n += 1;
  if ($("fSort").value && $("fSort").value !== "name_asc") n += 1;
  if ($("recipeFilterBadge")) $("recipeFilterBadge").textContent = String(n);
}

async function loadRecipes() {
  updateFilterBadge();
  const res = await AdminUI.api("GET", "/api/recipes?" + filterQuery().toString());
  if (!res.ok || !res.data) return;
  recipes = res.data.recipes || [];
  lastTotal = res.data.total != null ? Number(res.data.total) : recipes.length;
  if (res.data.targets) targets = res.data.targets;
  if (res.data.facets) facets = res.data.facets;
  if (Array.isArray(res.data.categories)) categories = res.data.categories;
  updateTargetHeaders();
  applyFacetLabels();
  renderKpis();
  renderRecipes();
  expanded.forEach((id) => {
    if (!historyCache[id]) loadRecipeHistory(id);
  });
}

function applyFacetLabels() {
  ['fCategory'].forEach(() => renderCategoryOptions());
  renderIngredientOptions();
  const f = facets || {};
  const k = f.kind || {};
  const s = f.status || {};
  setSelectLabels($("fKind"), {
    "": t("all"),
    dish: `${t("rp_kind_dish")} (${k.dish || 0})`,
    prep: `${t("rp_kind_prep")} (${k.prep || 0})`,
    basic_prep: `${t("rp_kind_basic")} (${k.basic_prep || 0})`,
  });
  setSelectLabels($("fStatus"), {
    "": t("mp_active_f"),
    all: `${t("all")} (${(s.active || 0) + (s.paused || 0) + (s.archived || 0)})`,
    active: `${t("active")} (${s.active || 0})`,
    paused: `${t("st_paused")} (${s.paused || 0})`,
    archived: `${t("st_archived_m")} (${s.archived || 0})`,
  });
  const a = f.alerts || {};
  setSelectLabels($("fAlert"), {
    "": t("all"),
    high_fc: `${t("rp_alert_fc")} (${a.high_fc || 0})`,
    high_tc: `${t("rp_alert_tc")} (${a.high_tc || 0})`,
    cost_error: `${t("rp_alert_cost_error")} (${a.cost_error || 0})`,
    no_price: `${t("rp_alert_no_price")} (${a.no_price || 0})`,
    estimated_output: `${t("rp_alert_estimated")} (${a.estimated_output || 0})`,
    unused: `${t("rp_alert_unused")} (${a.unused || 0})`,
  });
}

function setSelectLabels(select, map) {
  if (!select) return;
  const current = select.value;
  Array.from(select.options).forEach((opt) => {
    if (map[opt.value] !== undefined) opt.textContent = map[opt.value];
  });
  select.value = current;
}

// ---------------------------------------------------------------------------
// KPIs

function renderKpis() {
  const dishes = recipes.filter((r) => r.kind === "dish");
  const preps = recipes.filter((r) => r.kind !== "dish");
  const avg = (list, key) => {
    const vals = list.map((r) => r[key]).filter((v) => v != null && Number.isFinite(Number(v)));
    if (!vals.length) return null;
    return vals.reduce((s, v) => s + Number(v), 0) / vals.length;
  };
  const isOverFc = (r) => r.fc_pct != null && r.fc_pct > (r.fc_target || targets.fc_pct);
  const isOverTc = (r) => r.tc_pct != null && r.tc_pct > (r.tc_target || targets.tc_pct);
  const overFc = dishes.filter(isOverFc).length;
  const overTc = dishes.filter(isOverTc).length;
  const overAny = dishes.filter((r) => isOverFc(r) || isOverTc(r)).length;
  const avgBatch = avg(preps, "batch_cost");
  const totalBatch = preps.reduce((s, r) => s + Number(r.batch_cost || 0), 0);
  $("kpiCards").innerHTML = `
    <div class="kpi"><div class="label">${escapeHtml(t("js_dish"))}</div><div class="value">${dishes.length}</div><div class="sub">${escapeHtml(t("js_of_total", { total: recipes.length }))}</div></div>
    <div class="kpi"><div class="label">${escapeHtml(t("js_avg_fc"))}</div><div class="value">${pct(avg(dishes, "fc_pct"))}</div><div class="sub">${escapeHtml(t("js_target", { value: num(targets.fc_pct) }))}</div></div>
    <div class="kpi"><div class="label">${escapeHtml(t("js_avg_tc"))}</div><div class="value">${pct(avg(dishes, "tc_pct"))}</div><div class="sub">${escapeHtml(t("js_target", { value: num(targets.tc_pct) }))}</div></div>
    <div class="kpi"><div class="label">${escapeHtml(t("js_over_target"))}</div><div class="value">${overAny}</div><div class="sub">${escapeHtml(t("js_fc_tc_count", { fc: overFc, tc: overTc }))}</div></div>
    <div class="kpi"><div class="label">${escapeHtml(t("js_preps"))}</div><div class="value">${preps.length}</div><div class="sub">${escapeHtml(t("js_basic_prep_count", { count: preps.filter((r) => r.kind === "basic_prep").length }))}</div></div>
    <div class="kpi"><div class="label">${escapeHtml(t("js_avg_batch"))}</div><div class="value">${money(avgBatch)}</div><div class="sub">${escapeHtml(t("js_total_value", { value: money(totalBatch) }))}</div></div>
  `;
}

// ---------------------------------------------------------------------------
// Table and cards

function statusBadge(r) {
  if (r.status === "active") return "";
  return `<span class="badge badge-${r.status === "paused" ? "paused" : "archived"}">${escapeHtml(recipeStatusLabel(r.status))}</span>`;
}

function kindBadge(r) {
  const cls = r.kind === "dish" ? "badge-dish" : r.kind === "prep" ? "badge-prep" : "badge-basic";
  return `<span class="badge ${cls}">${escapeHtml(kindLabel(r.kind))}</span>`;
}

function rowActions(r) {
  const isPaused = r.status === "paused";
  const isArchived = r.status === "archived";
  return `
    <button class="btn btn-sm btn-secondary" type="button" data-expand="${escapeHtml(r.id)}" aria-expanded="${expanded.has(r.id) ? "true" : "false"}">${escapeHtml(t(expanded.has(r.id) ? "js_hide" : "js_details"))}</button>
    <button class="btn btn-sm btn-secondary" type="button" data-edit="${escapeHtml(r.id)}">${escapeHtml(t("js_edit"))}</button>
    <button class="btn btn-sm btn-secondary" type="button" data-pdf="${escapeHtml(r.id)}">PDF</button>
    ${!isArchived ? `<button class="btn btn-sm btn-secondary" type="button" data-status="${isPaused ? "active" : "paused"}" data-id="${escapeHtml(r.id)}">${escapeHtml(t(isPaused ? "js_activate" : "js_pause"))}</button>` : ""}
    ${!isArchived ? `<button class="btn btn-sm btn-secondary" type="button" data-archive="${escapeHtml(r.id)}">${escapeHtml(t("js_archive"))}</button>` : `<button class="btn btn-sm btn-secondary" type="button" data-status="active" data-id="${escapeHtml(r.id)}">${escapeHtml(t("js_restore"))}</button>`}
  `;
}

function detailHtml(r) {
  const batch = Number(r.batch_cost || 0);
  const seg = (v) => (batch > 0 ? Math.max(0, Math.round((Number(v || 0) / batch) * 1000) / 10) : 0);
  const segs = [
    { cls: "seg-food", label: t("js_food"), v: r.food_cost },
    { cls: "seg-pack", label: t("js_packaging"), v: r.packaging_cost },
    { cls: "seg-waste", label: t("js_waste"), v: r.waste_cost },
    { cls: "seg-extra", label: t("js_extra"), v: r.extras_cost },
  ];
  const usedIn = (r.used_in || [])
    .slice(0, 8)
    .map((u) => escapeHtml(u.name))
    .join(", ");
  const usedMore = (r.used_in || []).length > 8 ? ` +${r.used_in.length - 8}` : "";
  const usedText = (r.used_in || []).length ? `${usedIn}${usedMore}` : t("js_not_used");
  const errors = r.errors && r.errors.length
    ? `<div class="chips"><span class="chip chip-red">${escapeHtml(r.errors.join(", "))}</span></div>`
    : "";
  const linkChip = r.menu_item_name
    ? `<span class="chip">${escapeHtml(t("js_menu_item_chip", { name: r.menu_item_name }))}${r.menu_item_price != null ? " (" + money(r.menu_item_price) + ")" : ""}</span>`
    : `<span class="chip">${escapeHtml(t("js_rec_unlinked"))}</span>`;
  const canApply =
    r.kind === "dish" &&
    r.menu_item_id &&
    r.suggested_price != null &&
    Math.abs(Number(r.suggested_price) - Number(r.price || 0)) >= 0.005;
  const applyBtn = canApply
    ? `<div class="chips"><button class="btn btn-sm" type="button" data-apply-price="${escapeHtml(r.id)}">${escapeHtml(t("js_apply_suggested_btn", { price: money(r.suggested_price) }))}</button></div>`
    : "";
  const historyBlock = `<div class="history-block" data-history-block="${escapeHtml(r.id)}">${historyHtml(r.id)}</div>`;
  return `
    <div class="detail-grid">
      <div>
        <div class="stack-bar" role="img" aria-label="${escapeHtml(t("js_cost_dist_aria"))}">
          ${segs.map((s) => `<span class="${s.cls}" style="width:${seg(s.v)}%" title="${s.label}: ${fmt2(s.v)}"></span>`).join("")}
        </div>
        <div class="legend">
          ${segs.map((s) => `<span><i class="${s.cls}" style="background:${s.cls === "seg-food" ? "#14b8a6" : s.cls === "seg-pack" ? "#3b82f6" : s.cls === "seg-waste" ? "#f59e0b" : "#9ca3af"}"></i>${s.label}: ${fmt2(s.v)} (${batch > 0 ? Math.round((Number(s.v || 0) / batch) * 100) : 0}%)</span>`).join("")}
        </div>
        ${errors}
      </div>
      <div>
        <div class="chips">
          <span class="chip">${escapeHtml(t("js_batch_cost", { value: money(r.batch_cost) }))}</span>
          <span class="chip">${escapeHtml(t("js_portions_count", { value: r.portions == null ? "—" : num(r.portions) }))}</span>
          <span class="chip">${escapeHtml(t("js_portion_cost_chip", { value: money(r.portion_cost) }))}</span>
          ${r.kind === "basic_prep" ? `<span class="chip">${escapeHtml(t("js_cost_100_chip", { unit: r.output_unit || "g", value: money(r.cost_per_100) }))}</span>` : ""}
          <span class="chip">${escapeHtml(t("js_price_chip", { value: money(r.price) }))}</span>
          <span class="chip">${escapeHtml(t("js_profit_chip", { value: money(r.margin) }))}</span>
          <span class="chip">${escapeHtml(t("js_ideal_price", { value: money(r.ideal_price) }))}</span>
          <span class="chip">${escapeHtml(t("js_suggested_price", { value: money(r.suggested_price) }))}</span>
          <span class="chip">${escapeHtml(t("js_lines_chip", { count: r.line_count || 0 }))}</span>
          <span class="chip">${escapeHtml(t("js_used_in", { list: usedText }))}</span>
          ${linkChip}
        </div>
        <div class="chips">${alertsHtml(r)}</div>
        ${applyBtn}
        ${historyBlock}
      </div>
    </div>
  `;
}

function historyHtml(id) {
  const rows = historyCache[id];
  if (!rows) return `<h3>${escapeHtml(t("js_cost_history"))}</h3><div class="help">${escapeHtml(t("js_cost_history_loading"))}</div>`;
  if (!rows.length) return `<h3>${escapeHtml(t("js_cost_history"))}</h3><div class="help">${escapeHtml(t("js_cost_history_empty"))}</div>`;
  const body = rows
    .map((h, i) => {
      const prev = i > 0 ? rows[i - 1] : null;
      const delta = (cur, old) => {
        if (cur == null || old == null) return "—";
        const d = Number(cur) - Number(old);
        if (Math.abs(d) < 0.0001) return "0";
        return (d > 0 ? "+" : "") + fmt2(d);
      };
      const deltaFc = prev ? delta(h.fc_pct, prev.fc_pct) : "—";
      return `<tr>
        <td>${escapeHtml(h.date)}</td>
        <td class="num">${money(h.price)}</td>
        <td class="num">${money(h.portion_cost)}</td>
        <td class="num">${pct(h.fc_pct)}${prev && deltaFc !== "0" ? ` <small>(${deltaFc})</small>` : ""}</td>
        <td class="num">${pct(h.tc_pct)}</td>
        <td class="num">${money(h.margin)}</td>
      </tr>`;
    })
    .join("");
  return `<h3>${escapeHtml(t("js_history_title", { count: rows.length }))}</h3>
    <div class="table-wrap"><table class="report-table">
      <thead><tr><th>${escapeHtml(t("date"))}</th><th>${escapeHtml(t("price"))}</th><th>${escapeHtml(t("rp_col_portion_cost"))}</th><th>Food Cost %</th><th>Total Cost %</th><th>${escapeHtml(t("rp_profit"))}</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>`;
}

function renderRecipes() {
  const label = $("countLabel");
  if (label) label.textContent = t("js_count_from", { shown: recipes.length, total: lastTotal || recipes.length });
  if (!recipes.length) {
    $("recipesBody").innerHTML = `<tr><td colspan="7" class="empty">${escapeHtml(t("js_recipes_empty"))}</td></tr>`;
    $("recipesCards").innerHTML = `<div class="empty">${escapeHtml(t("js_recipes_empty"))}</div>`;
    return;
  }
  const fcTarget = Number(targets.fc_pct) || 30;
  const tcTarget = Number(targets.tc_pct) || 35;

  $("recipesBody").innerHTML = recipes
    .map((r) => {
      const fcOver = r.fc_pct != null && r.fc_pct > (r.fc_target || fcTarget);
      const tcOver = r.tc_pct != null && r.tc_pct > (r.tc_target || tcTarget);
      const open = expanded.has(r.id);
      const detail = open ? `<tr class="detail-row" data-detail="${escapeHtml(r.id)}"><td colspan="7">${detailHtml(r)}</td></tr>` : "";
      return `<tr class="${r.status !== "active" ? "inactive" : ""}" data-id="${escapeHtml(r.id)}">
        <td>
          <button class="name-btn" type="button" data-edit="${escapeHtml(r.id)}">${escapeHtml(r.name)}</button> ${alertDot(r)}
          ${kindBadge(r)} ${statusBadge(r)}
          <div class="meta-line">${escapeHtml(r.category_name || "")} · ${escapeHtml(outputSummary(r))}</div>
        </td>
        <td class="num" data-label="${escapeHtml(t("rp_cost_per_portion"))}">${money(r.portion_cost)}</td>
        <td class="num ${fcOver ? "over" : ""}" data-label="Food Cost %">${pct(r.fc_pct)}</td>
        <td class="num ${tcOver ? "over" : ""}" data-label="Total Cost %">${pct(r.tc_pct)}</td>
        <td class="num" data-label="${escapeHtml(t("price"))}">${money(r.price)}</td>
        <td class="num" data-label="${escapeHtml(t("rp_profit"))}">${money(r.margin)}</td>
        <td><div class="row-actions">${rowActions(r)}</div></td>
      </tr>${detail}`;
    })
    .join("");

  $("recipesCards").innerHTML = recipes
    .map((r) => {
      const fcOver = r.fc_pct != null && r.fc_pct > (r.fc_target || fcTarget);
      const tcOver = r.tc_pct != null && r.tc_pct > (r.tc_target || tcTarget);
      const isDish = r.kind === "dish";
      const kpis = isDish
        ? `
          <div class="card-kpi">${escapeHtml(t("rp_col_portion_cost"))}<b>${money(r.portion_cost)}</b></div>
          <div class="card-kpi">Food Cost %<b style="${fcOver ? "color:var(--danger)" : ""}">${pct(r.fc_pct)}</b></div>
          <div class="card-kpi">Total Cost %<b style="${tcOver ? "color:var(--danger)" : ""}">${pct(r.tc_pct)}</b></div>
          <div class="card-kpi">${escapeHtml(t("rp_profit"))}<b>${money(r.margin)}</b></div>`
        : `
          <div class="card-kpi">${escapeHtml(t("js_batch_cost_label"))}<b>${money(r.batch_cost)}</b></div>
          <div class="card-kpi">${r.kind === "basic_prep" ? escapeHtml(t("js_cost_100_label", { unit: r.output_unit || "g" })) : escapeHtml(t("rp_col_portion_cost"))}<b>${r.kind === "basic_prep" ? money(r.cost_per_100) : money(r.portion_cost)}</b></div>`;
      return `<div class="card ${r.status !== "active" ? "inactive" : ""}" data-id="${escapeHtml(r.id)}">
        <div class="card-head">
          <button class="name-btn" type="button" data-edit="${escapeHtml(r.id)}">${escapeHtml(r.name)}</button>
          ${alertDot(r)} ${kindBadge(r)} ${statusBadge(r)}
        </div>
        <div class="meta-line">${escapeHtml(r.category_name || "")} · ${escapeHtml(outputSummary(r))}</div>
        <div class="card-kpis">${kpis}</div>
        <div class="chips">
          <span class="chip">${escapeHtml(t("js_food"))} ${money(r.food_cost)}</span>
          <span class="chip">${escapeHtml(t("js_packaging"))} ${money(r.packaging_cost)}</span>
          <span class="chip">${escapeHtml(t("js_waste"))} ${money(r.waste_cost)}</span>
          <span class="chip">${escapeHtml(t("js_extra"))} ${money(r.extras_cost)}</span>
          <span class="chip">${escapeHtml(t("js_suggested_short", { value: money(r.suggested_price) }))}</span>
        </div>
        <div class="chips">${alertsHtml(r)}</div>
        <div class="card-actions">${rowActions(r)}</div>
      </div>`;
    })
    .join("");

  bindActions($("recipesBody"));
  bindActions($("recipesCards"));
}

function bindActions(root) {
  if (!root) return;
  root.querySelectorAll("[data-expand]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-expand");
      if (expanded.has(id)) expanded.delete(id);
      else expanded.add(id);
      renderRecipes();
      if (expanded.has(id) && !historyCache[id]) loadRecipeHistory(id);
    });
  });
  root.querySelectorAll("[data-apply-price]").forEach((btn) => {
    btn.addEventListener("click", () => applySuggestedPrice(btn.getAttribute("data-apply-price")));
  });
  root.querySelectorAll("[data-edit]").forEach((btn) => {
    btn.addEventListener("click", () => startEdit(btn.getAttribute("data-edit")));
  });
  root.querySelectorAll("[data-pdf]").forEach((btn) => {
    btn.addEventListener("click", () => downloadRecipePdf(btn.getAttribute("data-pdf")));
  });
  root.querySelectorAll("[data-status]").forEach((btn) => {
    btn.addEventListener("click", () => changeStatus(btn.getAttribute("data-id"), btn.getAttribute("data-status")));
  });
  root.querySelectorAll("[data-archive]").forEach((btn) => {
    btn.addEventListener("click", () => archiveRecipe(btn.getAttribute("data-archive")));
  });
}

async function loadRecipeHistory(id) {
  const res = await AdminUI.api("GET", `/api/recipes/${id}/history`);
  historyCache[id] = res.ok && res.data && Array.isArray(res.data.history) ? res.data.history : [];
  if (expanded.has(id)) renderRecipes();
}

async function applySuggestedPrice(id) {
  const r = recipes.find((x) => x.id === id);
  if (!r) return;
  const target = r.menu_item_name ? t("js_apply_suggested_item", { name: r.menu_item_name }) : "";
  if (!window.confirm(t("js_apply_suggested", { price: money(r.suggested_price), target }))) return;
  const res = await AdminUI.api("POST", `/api/recipes/${id}/apply-price`, {});
  if (!res.ok) return showMsg(res.error || t("js_apply_failed"), "error");
  showMsg(t("js_apply_done"), "success");
  delete historyCache[id];
  await loadOptions();
  await loadRecipes();
}

async function changeStatus(id, status) {
  if (status === "paused" && !window.confirm(t("js_confirm_pause"))) return;
  AdminUI.saveStatus("msg", "saving");
  const res = await AdminUI.api("PATCH", `/api/recipes/${id}`, { status });
  if (!res.ok) return AdminUI.saveStatus("msg", "error", res.error || t("js_status_failed"));
  AdminUI.saveStatus("msg", "saved", t(status === "paused" ? "js_paused_ok" : "js_active_ok"));
  await loadOptions();
  await loadRecipes();
}

async function archiveRecipe(id) {
  if (!window.confirm(t("js_confirm_archive_recipe"))) return;
  AdminUI.saveStatus("msg", "saving");
  const res = await AdminUI.api("PATCH", `/api/recipes/${id}`, { status: "archived" });
  if (!res.ok) return AdminUI.saveStatus("msg", "error", res.error || t("js_fail"));
  AdminUI.saveStatus("msg", "saved", t("js_archived_ok"));
  expanded.delete(id);
  await loadOptions();
  await loadRecipes();
}

async function downloadRecipePdf(id) {
  const token = localStorage.getItem("access_token");
  try {
    const res = await fetch(`/api/recipes/${id}/pdf`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      showMsg(t("js_pdf_failed"), "error");
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `recipe-${id}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showMsg(t("js_pdf_done"), "success");
  } catch (err) {
    showMsg(t("js_pdf_failed"), "error");
  }
}

function setView(mode) {
  viewMode = mode === "cards" ? "cards" : "table";
  $("recipesTableWrap").classList.toggle("hidden", viewMode !== "table");
  $("recipesCards").classList.toggle("hidden", viewMode !== "cards");
  $("viewTable").setAttribute("aria-pressed", String(viewMode === "table"));
  $("viewCards").setAttribute("aria-pressed", String(viewMode === "cards"));
}

// ---------------------------------------------------------------------------
// Inline form

function formEl(name) {
  return $("recipeForm").elements.namedItem(name);
}

function setFormValue(name, value) {
  const el = formEl(name);
  if (el) el.value = value == null ? "" : value;
}

function selectedKind() {
  const cat = categoryById($("formCategory").value);
  return cat ? cat.kind : "dish";
}

function syncFormKind() {
  const kind = selectedKind();
  if ($("formKindDisplay")) $("formKindDisplay").value = kindLabel(kind);
  const isBasic = kind === "basic_prep";
  const help = $("formTypeHelp");
  if (help) {
    help.textContent = t(
      isBasic ? "js_kind_help_basic" : kind === "prep" ? "js_kind_help_prep" : "js_kind_help_dish"
    );
  }
  if ($("btnSuggestOutput")) $("btnSuggestOutput").classList.toggle("hidden", !isBasic);
  updateModeFields();
}

function updateModeFields() {
  const kind = selectedKind();
  const mode = $("formPortionMode").value || "count";
  const modeLabel = $("formPortionMode") ? $("formPortionMode").closest("label") : null;
  if (modeLabel) modeLabel.classList.toggle("hidden", kind === "basic_prep");
  if ($("fieldServings")) {
    $("fieldServings").classList.toggle("hidden", kind === "basic_prep" || mode !== "count");
  }
  if ($("fieldOutputQty")) {
    $("fieldOutputQty").classList.toggle("hidden", kind !== "basic_prep" && mode === "count");
  }
  if ($("fieldOutputUnit")) {
    $("fieldOutputUnit").classList.toggle("hidden", kind !== "basic_prep" && mode === "count");
  }
  if ($("fieldPortionSize")) {
    $("fieldPortionSize").classList.toggle("hidden", kind === "basic_prep" || mode === "count");
  }
}

function openForm() {
  $("recipeFormWrap").classList.remove("hidden");
  if ($("recipeFormWrap").scrollIntoView) {
    try {
      $("recipeFormWrap").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      /* jsdom */
    }
  }
}

function resetFormFields() {
  const f = $("recipeForm");
  f.reset();
  setFormValue("servings_per_batch", 1);
  setFormValue("price", 0);
  setFormValue("waste_rate_pct", 0);
  setFormValue("mix_weight_pct", 0);
  setFormValue("extra_labor", 0);
  setFormValue("extra_packaging", 0);
  setFormValue("extra_overhead", 0);
  setFormValue("status", "active");
  setFormValue("portion_mode", "count");
  setFormValue("output_unit", "");
  const cat = categories.find((c) => c.kind === "dish") || categories[0];
  if (cat) $("formCategory").value = cat.id;
  renderFormMenuItemOptions();
  setFormValue("menu_item_id", "");
  if ($("recipeFormError")) $("recipeFormError").textContent = "";
  formLines = [];
  syncFormKind();
}

function startAdd() {
  editingId = null;
  $("recipeFormTitle").textContent = t("rp_add_recipe_title");
  resetFormFields();
  formLines.push({ key: lineKey++, table: "ing", material_id: "", sub_recipe_id: "", qty: 1 });
  renderFormLines();
  recalcFormCost();
  openForm();
}

function startEdit(id) {
  const r = recipes.find((x) => x.id === id);
  if (!r) return;
  editingId = id;
  $("recipeFormTitle").textContent = t("js_edit_title", { name: r.name });
  resetFormFields();
  if ($("formCategory")) $("formCategory").value = r.recipe_category_id || r.category_id || ($("formCategory").options[0] && $("formCategory").options[0].value) || "";
  setFormValue("name", r.name || "");
  setFormValue("price", r.price != null ? r.price : 0);
  setFormValue("waste_rate_pct", r.waste_rate_pct != null ? r.waste_rate_pct : 0);
  setFormValue("mix_weight_pct", r.mix_weight_pct != null ? r.mix_weight_pct : 0);
  setFormValue("portion_mode", r.kind === "basic_prep" ? "weight" : r.portion_mode || "count");
  setFormValue("servings_per_batch", r.servings_per_batch != null ? r.servings_per_batch : 1);
  setFormValue("portion_size", r.portion_size != null ? r.portion_size : "");
  setFormValue("output_qty", r.output_qty != null ? r.output_qty : "");
  setFormValue("output_unit", r.output_unit || "");
  setFormValue("fc_target", r.fc_target != null ? r.fc_target : "");
  setFormValue("tc_target", r.tc_target != null ? r.tc_target : "");
  setFormValue("extra_labor", r.extra_labor != null ? r.extra_labor : 0);
  setFormValue("extra_packaging", r.extra_packaging != null ? r.extra_packaging : 0);
  setFormValue("extra_overhead", r.extra_overhead != null ? r.extra_overhead : 0);
  setFormValue("status", r.status || "active");
  renderFormMenuItemOptions();
  setFormValue("menu_item_id", r.menu_item_id || "");
  formLines = (r.lines || []).map((l) => ({
    key: lineKey++,
    table: l.sub_recipe_id ? "sub" : l.group_type === "pack" ? "pack" : "ing",
    material_id: l.material_id || "",
    sub_recipe_id: l.sub_recipe_id || "",
    qty: l.qty != null ? l.qty : l.qty_per_unit,
  }));
  if (!formLines.length) {
    formLines.push({ key: lineKey++, table: "ing", material_id: "", sub_recipe_id: "", qty: 1 });
  }
  syncFormKind();
  renderFormLines();
  recalcFormCost();
  openForm();
}

function closeForm() {
  $("recipeFormWrap").classList.add("hidden");
  editingId = null;
  formLines = [];
}

function materialOptionsHtml(selectedId, packagingOnly) {
  const list = (options.materials || []).filter((m) => m.status === "active" || m.id === selectedId);
  const sorted = [...list].sort((a, b) => {
    const ap = (a.material_type === "packaging" ? 0 : 1) - (b.material_type === "packaging" ? 0 : 1);
    if (packagingOnly && ap !== 0) return ap;
    return String(a.name).localeCompare(String(b.name), "ar");
  });
  return (
    `<option value="">${escapeHtml(t("js_choose"))}</option>` +
    sorted
      .map((m) => {
        const inactive = m.status !== "active" ? escapeHtml(t("js_unknown_tag")) : "";
        return `<option value="${escapeHtml(m.id)}"${m.id === selectedId ? " selected" : ""}>${escapeHtml(m.name)}${inactive} — ${escapeHtml(m.unit || "")}</option>`;
      })
      .join("")
  );
}

function subRecipeOptionsHtml(selectedId) {
  const list = (options.recipes || []).filter(
    (r) => r.id !== editingId && r.status !== "archived" && (r.kind !== "dish" || r.id === selectedId)
  );
  return (
    `<option value="">${escapeHtml(t("js_choose"))}</option>` +
    list
      .map(
        (r) =>
          `<option value="${escapeHtml(r.id)}"${r.id === selectedId ? " selected" : ""}>${escapeHtml(r.name)} — ${escapeHtml(kindLabel(r.kind))}${r.portion_cost != null ? " (" + fmt2(r.portion_cost) + ")" : ""}</option>`
      )
      .join("")
  );
}

function renderFormLines() {
  if (!formLines.length) {
    $("formIngredientsBody").innerHTML = `<tr><td colspan="8" class="empty">${escapeHtml(t("js_no_ingredients"))}</td></tr>`;
  } else {
    $("formIngredientsBody").innerHTML = formLines
      .filter((l) => l.table === "ing")
      .map((l) => {
        const mat = materialById(l.material_id);
        const unit = mat ? mat.unit || "" : "";
        const ap = mat ? Number(mat.unit_cost || 0) / (Number(mat.conversion_factor) > 0 ? Number(mat.conversion_factor) : 1) : null;
        const yieldPct = mat ? Number(mat.yield_pct || 100) : null;
        const ep = mat && ap != null ? ap / ((yieldPct || 100) / 100) : null;
        const cost = lineCostFor(l);
        return `<tr data-key="${l.key}">
          <td class="line-main"><select data-field="material_id" data-key="${l.key}" aria-label="${escapeHtml(t("inv_item"))}">${materialOptionsHtml(l.material_id, false)}</select></td>
          <td data-label="${escapeHtml(t("rp_qty_ep"))}"><input type="number" min="0" step="0.001" data-field="qty" data-key="${l.key}" value="${escapeHtml(l.qty)}" aria-label="${escapeHtml(t("inv_qty"))}"></td>
          <td data-label="${escapeHtml(t("inv_unit"))}">${escapeHtml(unit || "—")}</td>
          <td class="num" data-label="${escapeHtml(t("rp_ap_price"))}">${ap == null ? "—" : fmt2(ap)}</td>
          <td class="num" data-label="Yield %">${yieldPct == null ? "—" : num(yieldPct) + "%"}</td>
          <td class="num" data-label="${escapeHtml(t("rp_ep_price"))}">${ep == null ? "—" : fmt2(ep)}</td>
          <td class="num" data-label="${escapeHtml(t("rp_cost"))}" data-cost-key="${l.key}">${cost == null ? "—" : fmt2(cost)}</td>
          <td class="line-remove"><button class="btn btn-sm btn-danger" type="button" data-remove-line="${l.key}" aria-label="${escapeHtml(t("js_remove_ingredient"))}">✕</button></td>
        </tr>`;
      })
      .join("");
    if (!formLines.some((l) => l.table === "ing")) {
      $("formIngredientsBody").innerHTML = `<tr><td colspan="8" class="empty">${escapeHtml(t("js_no_ingredients"))}</td></tr>`;
    }
  }

  const subs = formLines.filter((l) => l.table === "sub");
  $("formSubsBody").innerHTML = subs.length
    ? subs
        .map((l) => {
          const child = subRecipeById(l.sub_recipe_id);
          const unitCost = child && child.portion_cost != null ? Number(child.portion_cost) : null;
          const cost = lineCostFor(l);
          return `<tr data-key="${l.key}">
            <td class="line-main"><select data-field="sub_recipe_id" data-key="${l.key}" aria-label="${escapeHtml(t("rp_sub_recipe"))}">${subRecipeOptionsHtml(l.sub_recipe_id)}</select></td>
            <td data-label="${escapeHtml(t("rp_qty_portion_gram"))}"><input type="number" min="0" step="0.001" data-field="qty" data-key="${l.key}" value="${escapeHtml(l.qty)}" aria-label="${escapeHtml(t("inv_qty"))}"></td>
            <td class="num" data-label="${escapeHtml(t("rp_unit_cost"))}">${unitCost == null ? "—" : fmt2(unitCost)} ${child ? (child.kind === "basic_prep" ? escapeHtml(child.output_unit || "g") : escapeHtml(t("js_portion_unit"))) : ""}</td>
            <td class="num" data-label="${escapeHtml(t("rp_cost"))}" data-cost-key="${l.key}">${cost == null ? "—" : fmt2(cost)}</td>
            <td class="line-remove"><button class="btn btn-sm btn-danger" type="button" data-remove-line="${l.key}" aria-label="${escapeHtml(t("js_remove_sub"))}">✕</button></td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="5" class="empty">${escapeHtml(t("js_no_subs"))}</td></tr>`;

  const packs = formLines.filter((l) => l.table === "pack");
  $("formPacksBody").innerHTML = packs.length
    ? packs
        .map((l) => {
          const mat = materialById(l.material_id);
          const unit = mat ? mat.unit || "" : "";
          const ap = mat ? Number(mat.unit_cost || 0) / (Number(mat.conversion_factor) > 0 ? Number(mat.conversion_factor) : 1) : null;
          const cost = lineCostFor(l);
          return `<tr data-key="${l.key}">
            <td class="line-main"><select data-field="material_id" data-key="${l.key}" aria-label="${escapeHtml(t("rp_pack_material"))}">${materialOptionsHtml(l.material_id, true)}</select></td>
            <td data-label="${escapeHtml(t("inv_qty"))}"><input type="number" min="0" step="0.001" data-field="qty" data-key="${l.key}" value="${escapeHtml(l.qty)}" aria-label="${escapeHtml(t("inv_qty"))}"></td>
            <td data-label="${escapeHtml(t("inv_unit"))}">${escapeHtml(unit || "—")}</td>
            <td class="num" data-label="${escapeHtml(t("rp_unit_price"))}">${ap == null ? "—" : fmt2(ap)}</td>
            <td class="num" data-label="${escapeHtml(t("rp_cost"))}" data-cost-key="${l.key}">${cost == null ? "—" : fmt2(cost)}</td>
            <td class="line-remove"><button class="btn btn-sm btn-danger" type="button" data-remove-line="${l.key}" aria-label="${escapeHtml(t("js_remove_pack"))}">✕</button></td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="6" class="empty">${escapeHtml(t("js_no_pack"))}</td></tr>`;

  const linesText = (count) => `${count} ${t("js_lines_unit")}`;
  if ($("ingCount")) $("ingCount").textContent = linesText(formLines.filter((l) => l.table === "ing").length);
  if ($("subCount")) $("subCount").textContent = linesText(subs.length);
  if ($("packCount")) $("packCount").textContent = linesText(packs.length);

  const form = $("recipeForm");
  form.querySelectorAll("[data-field]").forEach((el) => {
    const key = Number(el.getAttribute("data-key"));
    const field = el.getAttribute("data-field");
    const line = formLines.find((l) => l.key === key);
    if (!line) return;
    const handler = () => {
      const target = formLines.find((l) => l.key === key);
      if (!target) return;
      if (field === "qty") {
        target.qty = el.value === "" ? "" : Number(el.value);
        const cost = lineCostFor(target);
        const cell = form.querySelector(`[data-cost-key="${key}"]`);
        if (cell) cell.textContent = cost == null ? "—" : fmt2(cost);
        recalcFormCost();
      } else {
        target[field] = el.value || "";
        renderFormLines();
        recalcFormCost();
      }
    };
    el.addEventListener(field === "qty" ? "input" : "change", handler);
  });
  form.querySelectorAll("[data-remove-line]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = Number(btn.getAttribute("data-remove-line"));
      formLines = formLines.filter((l) => l.key !== key);
      renderFormLines();
      recalcFormCost();
    });
  });
}

function recalcFormCost() {
  const kind = selectedKind();
  const price = Number(formEl("price") && formEl("price").value) || 0;
  const wastePct = Number(formEl("waste_rate_pct") && formEl("waste_rate_pct").value) || 0;
  const labor = Number(formEl("extra_labor") && formEl("extra_labor").value) || 0;
  const extraPack = Number(formEl("extra_packaging") && formEl("extra_packaging").value) || 0;
  const overhead = Number(formEl("extra_overhead") && formEl("extra_overhead").value) || 0;
  let food = 0;
  let packaging = 0;
  for (const line of formLines) {
    const cost = Number(lineCostFor(line) || 0);
    if (line.table === "pack") packaging += cost;
    else food += cost;
  }
  const waste = kind === "basic_prep" ? 0 : food * (wastePct / 100);
  const extras = labor + extraPack + overhead;
  const batch = food + packaging + waste + extras;

  const mode = formEl("portion_mode") ? formEl("portion_mode").value : "count";
  const outputQty = Number(formEl("output_qty") && formEl("output_qty").value);
  const portionSize = Number(formEl("portion_size") && formEl("portion_size").value);
  const servings = Number(formEl("servings_per_batch") && formEl("servings_per_batch").value);
  let portions = null;
  if (kind === "basic_prep") portions = outputQty > 0 ? outputQty : null;
  else if (mode === "weight" || mode === "volume") portions = outputQty > 0 && portionSize > 0 ? outputQty / portionSize : null;
  else portions = servings > 0 ? servings : null;

  const portionCost = portions != null ? batch / portions : null;
  const fcTarget = Number(formEl("fc_target") && formEl("fc_target").value) || Number(targets.fc_pct) || 30;
  const tcTarget = Number(formEl("tc_target") && formEl("tc_target").value) || Number(targets.tc_pct) || 35;
  const foodPer = portions != null ? food / portions : null;
  const fc = price > 0 && foodPer != null ? (foodPer / price) * 100 : null;
  const tc = price > 0 && portionCost != null ? (portionCost / price) * 100 : null;
  const margin = price > 0 && portionCost != null ? price - portionCost : null;
  const ideal = kind !== "basic_prep" && foodPer != null && fcTarget > 0 ? foodPer / (fcTarget / 100) : null;
  const pricingConst = Number(targets.pricing_constant) > 0 ? Number(targets.pricing_constant) : 0.4;
  const suggested = portionCost != null ? Math.round(Math.max(portionCost / pricingConst, price) / 5) * 5 : null;
  const costPer100 = kind === "basic_prep" && outputQty > 0 ? (batch / outputQty) * 100 : null;

  const cell = (label, value, over) =>
    `<div class="cost-cell">${label}<b style="${over ? "color:var(--danger)" : ""}">${value}</b></div>`;
  $("formCostPanel").innerHTML =
    cell(escapeHtml(t("js_food")), money(food)) +
    cell(escapeHtml(t("js_packaging")), money(packaging)) +
    cell(escapeHtml(t("js_waste")), money(waste)) +
    cell(escapeHtml(t("js_extra")), money(extras)) +
    cell(escapeHtml(t("js_batch_cost_label")), money(batch)) +
    cell(escapeHtml(t(kind === "basic_prep" ? "js_output_label" : "js_portions_label")), portions == null ? "—" : num(portions)) +
    (kind === "basic_prep"
      ? cell(escapeHtml(t("js_cost_100_label", { unit: formEl("output_unit").value || "g" })), money(costPer100))
      : cell(escapeHtml(t("rp_col_portion_cost")), money(portionCost))) +
    cell("Food Cost %", pct(fc), fc != null && fc > fcTarget) +
    cell("Total Cost %", pct(tc), tc != null && tc > tcTarget) +
    cell(escapeHtml(t("rp_profit")), money(margin)) +
    cell(escapeHtml(t("js_ideal_label")), money(ideal)) +
    cell(escapeHtml(t("js_suggested_saved")), money(suggested));
}

function addLine(table) {
  formLines.push({
    key: lineKey++,
    table,
    material_id: "",
    sub_recipe_id: "",
    qty: 1,
  });
  renderFormLines();
  recalcFormCost();
}

function suggestOutput() {
  const total = formLines
    .filter((l) => l.table !== "pack")
    .reduce((sum, l) => sum + (Number(l.qty) || 0), 0);
  if (!(total > 0)) {
    showMsg(t("js_add_ingredients_first"), "error");
    return;
  }
  setFormValue("output_qty", Math.round(total * 1000) / 1000);
  if (!formEl("output_unit").value) setFormValue("output_unit", "g");
  recalcFormCost();
}

async function saveForm(e) {
  e.preventDefault();
  const errorEl = $("recipeFormError");
  if (errorEl) errorEl.textContent = "";
  const name = String(formEl("name").value || "").trim();
  if (!name) {
    if (errorEl) errorEl.textContent = t("js_name_required");
    return;
  }
  const categoryId = $("formCategory").value;
  if (!categoryId) {
    if (errorEl) errorEl.textContent = t("js_choose_category");
    return;
  }
  const kind = selectedKind();
  const mode = kind === "basic_prep" ? "weight" : formEl("portion_mode").value || "count";
  const numberOf = (name) => {
    const v = formEl(name).value;
    return v === "" ? null : Number(v);
  };
  const payload = {
    name,
    recipe_category_id: categoryId,
    price: Number(formEl("price").value) || 0,
    waste_rate_pct: Number(formEl("waste_rate_pct").value) || 0,
    mix_weight_pct: Number(formEl("mix_weight_pct").value) || 0,
    portion_mode: mode,
    servings_per_batch: mode === "count" ? Number(formEl("servings_per_batch").value) || 0 : 1,
    portion_size: mode === "count" ? null : numberOf("portion_size"),
    output_qty: numberOf("output_qty"),
    output_unit: formEl("output_unit").value || null,
    fc_target: numberOf("fc_target"),
    tc_target: numberOf("tc_target"),
    extra_labor: Number(formEl("extra_labor").value) || 0,
    extra_packaging: Number(formEl("extra_packaging").value) || 0,
    extra_overhead: Number(formEl("extra_overhead").value) || 0,
    status: formEl("status").value || "active",
    menu_item_id: (formEl("menu_item_id") && formEl("menu_item_id").value) || null,
    lines: formLines
      .filter((l) => (l.table === "sub" ? l.sub_recipe_id : l.material_id) && Number(l.qty) > 0)
      .map((l) => {
        if (l.table === "sub") {
          return { sub_recipe_id: l.sub_recipe_id, qty: Number(l.qty), group_type: "food" };
        }
        return { material_id: l.material_id, qty: Number(l.qty), group_type: l.table === "pack" ? "pack" : "food" };
      }),
  };
  if (kind === "basic_prep" && !payload.output_unit) payload.output_unit = "g";
  if (kind === "basic_prep" && !(Number(payload.output_qty) > 0)) {
    if (errorEl) errorEl.textContent = t("js_basic_output_required");
    return;
  }
  if ((mode === "weight" || mode === "volume") && kind !== "basic_prep") {
    if (!(Number(payload.output_qty) > 0) || !(Number(payload.portion_size) > 0)) {
      if (errorEl) errorEl.textContent = t("js_batch_portion_required");
      return;
    }
  }
  const res = editingId
    ? await AdminUI.api("PATCH", `/api/recipes/${editingId}`, payload)
    : await AdminUI.api("POST", "/api/recipes", payload);
  if (!res.ok) {
    const message = res.error || t("js_save_failed");
    if (errorEl) errorEl.textContent = message;
    showMsg(message, "error");
    return;
  }
  showMsg(t("js_recipe_saved"), "success");
  closeForm();
  await loadOptions();
  await loadRecipes();
}

// ---------------------------------------------------------------------------
// Categories modal

async function openCategories() {
  $("categoriesModal").classList.remove("hidden");
  await loadCategoriesList();
}

async function loadCategoriesList() {
  const res = await AdminUI.api("GET", "/api/recipes/categories");
  if (!res.ok || !res.data) return;
  allCategories = res.data.categories || [];
  renderCategoriesList();
}

function renderCategoriesList() {
  const wrap = $("categoriesList");
  if (!allCategories.length) {
    wrap.innerHTML = `<div class="empty">${escapeHtml(t("js_no_categories"))}</div>`;
    return;
  }
  wrap.innerHTML = allCategories
    .map(
      (c) => `<div class="cat-row" data-cat="${escapeHtml(c.id)}">
        <input type="text" value="${escapeHtml(c.name)}" data-cat-name="${escapeHtml(c.id)}" aria-label="${escapeHtml(t("rp_category_name"))}">
        <select data-cat-kind="${escapeHtml(c.id)}" aria-label="${escapeHtml(t("rp_category_kind"))}">
          <option value="dish"${c.kind === "dish" ? " selected" : ""}>${escapeHtml(t("rp_kind_dish"))}</option>
          <option value="prep"${c.kind === "prep" ? " selected" : ""}>${escapeHtml(t("rp_kind_prep"))}</option>
          <option value="basic_prep"${c.kind === "basic_prep" ? " selected" : ""}>${escapeHtml(t("rp_kind_basic"))}</option>
        </select>
        <label class="help"><input type="checkbox" data-cat-sellable="${escapeHtml(c.id)}"${c.is_sellable ? " checked" : ""}> ${escapeHtml(t("rp_sellable"))}</label>
        <button class="btn btn-sm btn-secondary" type="button" data-cat-save="${escapeHtml(c.id)}">${escapeHtml(t("save"))}</button>
        <button class="btn btn-sm btn-danger" type="button" data-cat-delete="${escapeHtml(c.id)}"${c.usage_count > 0 ? ` title="${escapeHtml(t("js_used_in_recipes"))}"` : ""}>${escapeHtml(t("js_delete"))}</button>
      </div>`
    )
    .join("");
  wrap.querySelectorAll("[data-cat-save]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-cat-save");
      const name = wrap.querySelector(`[data-cat-name="${id}"]`).value.trim();
      const kind = wrap.querySelector(`[data-cat-kind="${id}"]`).value;
      const isSellable = wrap.querySelector(`[data-cat-sellable="${id}"]`).checked;
      const res = await AdminUI.api("PATCH", `/api/recipes/categories/${id}`, { name, kind, is_sellable: isSellable });
      if (!res.ok) return showMsg(res.error || t("js_category_save_failed"), "error");
      showMsg(t("js_category_saved"), "success");
      await loadCategoriesList();
      await loadOptions();
      await loadRecipes();
    });
  });
  wrap.querySelectorAll("[data-cat-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!window.confirm(t("js_confirm_delete_category"))) return;
      const id = btn.getAttribute("data-cat-delete");
      const res = await AdminUI.api("DELETE", `/api/recipes/categories/${id}`);
      if (!res.ok) return showMsg(res.error || t("js_category_delete_failed"), "error");
      showMsg(t("js_category_deleted"), "success");
      await loadCategoriesList();
      await loadOptions();
      await loadRecipes();
    });
  });
}

// ---------------------------------------------------------------------------
// Import modal

function openImport() {
  importCsv = "";
  $("importModal").classList.remove("hidden");
  if ($("importSummary")) $("importSummary").textContent = "";
  if ($("importPreviewWrap")) $("importPreviewWrap").classList.add("hidden");
  if ($("importPreviewBody")) $("importPreviewBody").innerHTML = "";
  if ($("btnImportCommit")) $("btnImportCommit").classList.add("hidden");
  if ($("importFile")) $("importFile").value = "";
}

function closeImport() {
  $("importModal").classList.add("hidden");
}

async function downloadTemplate() {
  const token = localStorage.getItem("access_token");
  try {
    const res = await fetch("/api/recipes/import/template", {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error("failed");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "recipes-template.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    showMsg(t("js_template_failed"), "error");
  }
}

async function previewImportFromFile() {
  const file = $("importFile").files && $("importFile").files[0];
  if (!file) return;
  if (!/\.csv$/i.test(file.name)) {
    showMsg(t("js_use_csv"), "error");
    return;
  }
  importCsv =
    typeof file.text === "function"
      ? await file.text()
      : await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(reader.error || new Error("read failed"));
          reader.readAsText(file);
        });
  const res = await AdminUI.api("POST", "/api/recipes/import/preview", { csv: importCsv });
  if (!res.ok || !res.data) {
    showMsg(res.error || t("js_read_failed"), "error");
    return;
  }
  const data = res.data;
  $("importSummary").textContent = t("js_import_summary", { total: data.total, valid: data.valid_count, invalid: data.invalid_count });
  $("importPreviewWrap").classList.remove("hidden");
  $("importPreviewBody").innerHTML = (data.preview || [])
    .map(
      (p) => `<tr>
        <td>${p.index}</td>
        <td>${escapeHtml(p.name || "—")}</td>
        <td>${escapeHtml(p.category_name || t("js_default"))}</td>
        <td>${p.lines_count}</td>
        <td>${p.valid ? `<span class="badge">${escapeHtml(t("js_valid"))}</span>` : `<span class="chip chip-red">${escapeHtml((p.errors || []).join("; "))}</span>`}</td>
      </tr>`
    )
    .join("");
  $("btnImportCommit").classList.toggle("hidden", !(data.valid_count > 0));
}

async function commitImport() {
  const res = await AdminUI.api("POST", "/api/recipes/import/commit", { csv: importCsv });
  if (!res.ok || !res.data) {
    showMsg(res.error || t("js_import_failed"), "error");
    return;
  }
  showMsg(t("js_imported", { created: res.data.created, failed: res.data.failed }), res.data.failed ? "error" : "success");
  closeImport();
  await loadOptions();
  await loadRecipes();
}

// ---------------------------------------------------------------------------
// Reports: menu engineering, purchase plan, waste

function isoDate(d) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function ensureRange(fromId, toId, days) {
  if ($(toId) && !$(toId).value) $(toId).value = isoDate(new Date());
  if ($(fromId) && !$(fromId).value) {
    const start = new Date();
    start.setDate(start.getDate() - (days - 1));
    $(fromId).value = isoDate(start);
  }
}

function rangeQuery(fromId, toId) {
  const params = new URLSearchParams();
  if ($(fromId) && $(fromId).value) params.set("from", $(fromId).value);
  if ($(toId) && $(toId).value) params.set("to", $(toId).value);
  return params.toString();
}

function closeModal(id) {
  const el = $(id);
  if (el) el.classList.add("hidden");
}

function summaryChip(label, value) {
  return `<span class="chip">${escapeHtml(label)}: ${escapeHtml(value)}</span>`;
}

async function openMenuEng() {
  $("menuEngModal").classList.remove("hidden");
  ensureRange("menuEngFrom", "menuEngTo", 30);
  await loadMenuEng();
}

async function loadMenuEng() {
  const res = await AdminUI.api("GET", "/api/recipes/sales-mix?" + rangeQuery("menuEngFrom", "menuEngTo"));
  if (!res.ok || !res.data) {
    showMsg(res.error || t("js_load_menu_eng_failed"), "error");
    return;
  }
  const data = res.data;
  const dishes = data.dishes || [];
  const totalQty = dishes.reduce((s, d) => s + Number(d.qty_sold || 0), 0);
  const totalRev = dishes.reduce((s, d) => s + Number(d.revenue || 0), 0);
  $("menuEngSummary").innerHTML =
    summaryChip(t("js_summary_period"), `${data.from || ""} ← ${data.to || ""}`) +
    summaryChip(t("js_qty_sold"), num(totalQty)) +
    summaryChip(t("js_revenue"), money(totalRev)) +
    summaryChip(t("js_median_qty"), num(data.medians && data.medians.qty)) +
    summaryChip(t("js_median_profit"), money(data.medians && data.medians.margin));
  $("menuEngBody").innerHTML = dishes.length
    ? dishes
        .map((d) => {
          const cls = d.classification || "none";
          return `<tr>
            <td>${escapeHtml(d.name)}${d.menu_item_name ? `<div class="help">${escapeHtml(d.menu_item_name)}</div>` : ""}</td>
            <td class="num">${num(d.qty_sold)}</td>
            <td class="num">${money(d.revenue)}</td>
            <td class="num">${money(d.avg_price)}</td>
            <td class="num">${money(d.portion_cost)}</td>
            <td class="num">${pct(d.fc_pct)}</td>
            <td class="num">${money(d.margin)}</td>
            <td class="num">${money(d.total_margin)}</td>
            <td><span class="badge badge-${escapeHtml(cls)}">${escapeHtml(menuClassLabel(cls))}</span></td>
            <td>${escapeHtml(menuRecLabel(d.recommendation))}</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="10" class="empty">${escapeHtml(t("js_no_sellable_dishes"))}</td></tr>`;
}

async function openPurchasePlan() {
  $("purchasePlanModal").classList.remove("hidden");
  ensureRange("purchaseFrom", "purchaseTo", 7);
  await loadPurchasePlan();
}

async function loadPurchasePlan() {
  const res = await AdminUI.api("GET", "/api/recipes/purchase-plan?" + rangeQuery("purchaseFrom", "purchaseTo"));
  if (!res.ok || !res.data) {
    showMsg(res.error || t("js_load_purchase_failed"), "error");
    return;
  }
  const data = res.data;
  const items = data.items || [];
  const totals = data.totals || {};
  $("purchaseSummary").innerHTML =
    summaryChip(t("js_summary_period"), `${data.from || ""} ← ${data.to || ""}`) +
    summaryChip(t("js_required_materials"), num(totals.materials || 0)) +
    summaryChip(t("js_short_materials"), num(totals.short_items || 0)) +
    summaryChip(t("js_required_cost"), money(totals.required_cost)) +
    summaryChip(t("rp_col_shortage_cost"), money(totals.short_cost));
  $("purchaseBody").innerHTML = items.length
    ? items
        .map(
          (i) => `<tr>
            <td>${escapeHtml(i.name)}</td>
            <td>${escapeHtml(i.unit || "—")}</td>
            <td class="num">${num(i.required_qty)}</td>
            <td class="num">${num(i.stock_qty)}</td>
            <td class="num"${i.short_qty > 0 ? ' style="color:var(--danger);font-weight:700"' : ""}>${num(i.short_qty)}</td>
            <td class="num">${money(i.unit_cost)}</td>
            <td class="num">${money(i.cost)}</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="7" class="empty">${escapeHtml(t("js_no_linked_sales"))}</td></tr>`;
}

async function openWasteReport() {
  $("wasteReportModal").classList.remove("hidden");
  ensureRange("wasteFrom", "wasteTo", 30);
  await loadWasteReport();
}

async function loadWasteReport() {
  const res = await AdminUI.api("GET", "/api/recipes/waste-report?" + rangeQuery("wasteFrom", "wasteTo"));
  if (!res.ok || !res.data) {
    showMsg(res.error || t("js_load_waste_failed"), "error");
    return;
  }
  const data = res.data;
  const totals = data.totals || {};
  const variance = Number(totals.variance || 0);
  $("wasteSummary").innerHTML =
    summaryChip(t("js_summary_period"), `${data.from || ""} ← ${data.to || ""}`) +
    summaryChip(t("rp_waste_expected"), money(totals.expected_waste)) +
    summaryChip(t("js_actual_waste"), money(totals.actual_waste)) +
    `<span class="chip"${variance > 0 ? ' style="border-color:var(--danger);color:var(--danger)"' : ""}>${escapeHtml(t("js_variance", { value: money(variance) }))}${totals.variance_pct == null ? "" : ` (${pct(totals.variance_pct)})`}</span>`;
  const byRecipe = data.by_recipe || [];
  $("wasteByRecipeBody").innerHTML = byRecipe.length
    ? byRecipe
        .map(
          (r) => `<tr><td>${escapeHtml(r.name)}</td><td class="num">${num(r.qty_sold)}</td><td class="num">${num(r.waste_rate_pct)}%</td><td class="num">${money(r.expected_waste)}</td></tr>`
        )
        .join("")
    : `<tr><td colspan="4" class="empty">${escapeHtml(t("js_no_linked_period"))}</td></tr>`;
  const byMaterial = data.by_material || [];
  $("wasteByMaterialBody").innerHTML = byMaterial.length
    ? byMaterial
        .map(
          (m) => `<tr><td>${escapeHtml(m.name)}</td><td class="num">${num(m.qty)} ${escapeHtml(m.unit || "")}</td><td class="num">${money(m.actual_waste)}</td></tr>`
        )
        .join("")
    : `<tr><td colspan="3" class="empty">${escapeHtml(t("js_no_waste_moves"))}</td></tr>`;
}

// ---------------------------------------------------------------------------
// Static wiring

$("viewTable").addEventListener("click", () => setView("table"));
$("viewCards").addEventListener("click", () => setView("cards"));
$("btnAddRecipe").addEventListener("click", startAdd);
$("btnImport").addEventListener("click", openImport);
$("btnCategories").addEventListener("click", openCategories);
$("closeRecipeForm").addEventListener("click", closeForm);
$("btnCancelRecipe").addEventListener("click", closeForm);
$("btnSuggestOutput").addEventListener("click", suggestOutput);
$("addIngredientLine").addEventListener("click", () => addLine("ing"));
$("addSubLine").addEventListener("click", () => addLine("sub"));
$("addPackLine").addEventListener("click", () => addLine("pack"));

$("recipeForm").addEventListener("submit", saveForm);
$("recipeForm").addEventListener("input", (e) => {
  const name = e.target && e.target.name;
  if (["price", "waste_rate_pct", "extra_labor", "extra_packaging", "extra_overhead", "output_qty", "portion_size", "servings_per_batch", "fc_target", "tc_target"].includes(name)) {
    recalcFormCost();
  }
});
$("recipeForm").addEventListener("change", (e) => {
  const name = e.target && e.target.name;
  if (name === "portion_mode" || name === "output_unit") {
    updateModeFields();
    recalcFormCost();
  }
});
$("formCategory").addEventListener("change", () => {
  syncFormKind();
  recalcFormCost();
});
$("formPortionMode").addEventListener("change", () => {
  updateModeFields();
  recalcFormCost();
});

$("filtersForm").addEventListener("submit", (e) => {
  e.preventDefault();
  loadRecipes();
});
$("fSearch").addEventListener("input", () => {
  updateFilterBadge();
  clearTimeout($("fSearch")._timer);
  $("fSearch")._timer = setTimeout(loadRecipes, 250);
});
["fCategory", "fKind", "fStatus", "fAlert", "fIngredient", "fSort"].forEach((id) => {
  $(id).addEventListener("change", () => loadRecipes());
});
$("clearFilters").addEventListener("click", () => {
  $("fSearch").value = "";
  $("fCategory").value = "";
  $("fKind").value = "";
  $("fStatus").value = "";
  $("fAlert").value = "";
  $("fIngredient").value = "";
  $("fSort").value = "name_asc";
  loadRecipes();
});

$("targetsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const payload = {
    fc_pct: Number(f.elements.namedItem("fc_pct").value),
    tc_pct: Number(f.elements.namedItem("tc_pct").value),
    pricing_constant: Number(f.elements.namedItem("pricing_constant").value),
  };
  const res = await AdminUI.api("PATCH", "/api/recipes/targets", payload);
  if (!res.ok) return showMsg(res.error || t("js_targets_failed"), "error");
  showMsg(t("js_targets_saved"), "success");
  await loadTargets();
  await loadRecipes();
});

$("closeImport").addEventListener("click", closeImport);
$("btnImportCancel").addEventListener("click", closeImport);
$("btnDownloadTemplate").addEventListener("click", downloadTemplate);
$("importFile").addEventListener("change", previewImportFromFile);
$("btnImportCommit").addEventListener("click", commitImport);
$("closeCategories").addEventListener("click", () => $("categoriesModal").classList.add("hidden"));
$("btnMenuEng").addEventListener("click", openMenuEng);
$("btnPurchasePlan").addEventListener("click", openPurchasePlan);
$("btnWasteReport").addEventListener("click", openWasteReport);
$("closeMenuEng").addEventListener("click", () => closeModal("menuEngModal"));
$("closePurchasePlan").addEventListener("click", () => closeModal("purchasePlanModal"));
$("closeWasteReport").addEventListener("click", () => closeModal("wasteReportModal"));
$("menuEngReload").addEventListener("click", loadMenuEng);
$("purchaseReload").addEventListener("click", loadPurchasePlan);
$("wasteReload").addEventListener("click", loadWasteReport);
$("categoryForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const name = f.elements.namedItem("name").value.trim();
  const kind = f.elements.namedItem("kind").value;
  const isSellable = f.elements.namedItem("is_sellable").value === "true";
  if (!name) {
    if (window.RManForms) window.RManForms.showFieldError(f.querySelector('[name="name"]'), t("js_category_name_required"));
    return showMsg(t("js_category_name_required"), "error");
  }
  const res = await AdminUI.api("POST", "/api/recipes/categories", { name, kind, is_sellable: isSellable });
  if (!res.ok) return showMsg(res.error || t("js_category_add_failed"), "error");
  f.reset();
  showMsg(t("js_category_added"), "success");
  await loadCategoriesList();
  await loadOptions();
  await loadRecipes();
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("importModal").classList.contains("hidden")) closeImport();
  if (!$("categoriesModal").classList.contains("hidden")) $("categoriesModal").classList.add("hidden");
  closeModal("menuEngModal");
  closeModal("purchasePlanModal");
  closeModal("wasteReportModal");
  if (!$("recipeFormWrap").classList.contains("hidden")) closeForm();
});

window.addEventListener("storage", (e) => {
  if (e.key === "rman-inv-unit-cost") {
    loadOptions();
    loadRecipes();
  }
});

async function init() {
  updateCurrencyLabels();
  await loadTargets();
  await loadOptions();
  const ingredientParam = new URLSearchParams(window.location.search).get("ingredient_id");
  if (ingredientParam) $("fIngredient").value = ingredientParam;
  await loadRecipes();
  setView("table");
  syncFormKind();
}

document.addEventListener("rman:currencychange", updateCurrencyLabels);
document.addEventListener("DOMContentLoaded", init);
