"use strict";

const AdminUI = window.AdminUI;
const $ = (id) => document.getElementById(id);
function formField(form, name) {
  return form.elements.namedItem(name);
}

let recipes = [];
let categories = [];
let inventory = [];
let targets = { fc_pct: 30, tc_pct: 35 };
let selectedId = null;
let facets = null;
let viewMode = "table";
const expanded = new Set();
const details = new Map();

function showMsg(text, kind) {
  const el = $("msg");
  el.textContent = text;
  el.className = "alert show " + (kind === "error" ? "alert-error" : "alert-success");
  setTimeout(() => (el.className = "alert"), 3000);
}

async function loadCategories() {
  const res = await AdminUI.api("GET", "/api/menu");
  categories = (res.data && res.data.categories) || [];
  const opts = categories.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("");
  $("formCategory").innerHTML = `<option value="">—</option>${opts}`;
  renderCategoryFilter();
}

function renderCategoryFilter() {
  const counts = (facets && facets.categories) || {};
  const current = $("fCategory").value;
  const opts = categories
    .map((c) => `<option value="${c.id}">${escapeHtml(c.name)} (${counts[c.id] || 0})</option>`)
    .join("");
  $("fCategory").innerHTML = `<option value="">الكل</option>${opts}`;
  $("fCategory").value = current;
}

function setOptionLabels(select, labels) {
  if (!select) return;
  const current = select.value;
  Array.from(select.options).forEach((opt) => {
    if (labels[opt.value] !== undefined) opt.textContent = labels[opt.value];
  });
  select.value = current;
}

function applyFacets() {
  const f = facets || {};
  const t = f.type || {};
  const s = f.status || {};
  setOptionLabels($("fType"), {
    "": "الكل",
    sold: `مبيعة (${t.sold || 0})`,
    prep: `تحضير (${t.prep || 0})`,
  });
  setOptionLabels($("fStatus"), {
    "": "النشطة",
    all: "الكل",
    active: `نشطة (${s.active || 0})`,
    archived: `مؤرشفة (${s.archived || 0})`,
    suspended: `موقوفة (${s.suspended || 0})`,
  });
  renderCategoryFilter();
}

function updateFilterBadge() {
  let n = 0;
  if ($("fSearch").value.trim()) n += 1;
  if ($("fType").value) n += 1;
  if ($("fStatus").value) n += 1;
  if ($("fAlert").value) n += 1;
  if ($("fCategory").value) n += 1;
  if ($("fIngredient").value) n += 1;
  $("recipeFilterBadge").textContent = String(n);
}

async function loadTargets() {
  const res = await AdminUI.api("GET", "/api/recipes/targets");
  if (res.ok && res.data && res.data.targets) {
    targets = res.data.targets;
    const f = $("targetsForm");
    formField(f, "fc_pct").value = targets.fc_pct;
    formField(f, "tc_pct").value = targets.tc_pct;
  }
}

async function loadInventory() {
  const res = await AdminUI.api("GET", "/api/inventory");
  inventory = (res.data && res.data.items) || [];
  const opts = inventory
    .map((i) => `<option value="${i.id}">${escapeHtml(i.name)} (${escapeHtml(i.unit)})</option>`)
    .join("");
  $("usageIngredient").innerHTML = `<option value="">—</option>${opts}`;
  $("fIngredient").innerHTML = `<option value="">الكل</option>${opts}`;
}

async function loadRecipes() {
  updateFilterBadge();
  const params = new URLSearchParams();
  const q = $("fSearch").value.trim();
  if (q) params.set("q", q);
  const type = $("fType").value;
  if (type) params.set("type", type);
  const status = $("fStatus").value;
  if (status) params.set("status", status);
  const alert = $("fAlert").value;
  if (alert) params.set("alert", alert);
  const category = $("fCategory").value;
  if (category) params.set("category_id", category);
  const ingredient = $("fIngredient").value;
  if (ingredient) params.set("ingredient_id", ingredient);

  const res = await AdminUI.api("GET", "/api/recipes?" + params.toString());
  recipes = (res.data && res.data.recipes) || [];
  if (res.data && res.data.targets) targets = res.data.targets;
  if (res.data && res.data.facets) facets = res.data.facets;
  applyFacets();
  renderRecipes();
}

function actionButtons(r) {
  return `
    <button class="btn btn-sm btn-secondary" data-expand="${r.id}" aria-expanded="${expanded.has(r.id)}">تفاصيل</button>
    <button class="btn btn-sm btn-secondary" data-edit="${r.id}">تعديل</button>
    <button class="btn btn-sm" data-cost="${r.id}">تكلفة</button>
    <button class="btn btn-sm btn-secondary" data-pdf="${r.id}">PDF</button>
    ${r.status !== "archived" ? `<button class="btn btn-sm" data-archive="${r.id}">أرشفة</button>` : ""}`;
}

function detailHtml(r) {
  const d = details.get(r.id);
  if (!d) return `<div class="empty">جاري تحميل التفاصيل…</div>`;
  const food = Number(d.food_cost || 0);
  const pack = Number(d.pack_cost || 0);
  const max = Math.max(food, pack, 0.0001);
  const pct = (v) => Math.max(0, Math.min(100, Math.round((v / max) * 100)));
  const usedIn = (d.used_in || []).map((u) => escapeHtml(u.name)).join("، ") || "غير مستخدمة في وصفات أخرى";
  return `<div class="bars">
      <div class="bar-row"><span>تكلفة الطعام</span><div class="bar-track"><div class="bar bar-food" style="width:${pct(food)}%"></div></div><span>${AdminUI.formatMoney(food)}</span></div>
      <div class="bar-row"><span>التغليف</span><div class="bar-track"><div class="bar bar-pack" style="width:${pct(pack)}%"></div></div><span>${AdminUI.formatMoney(pack)}</span></div>
    </div>
    <div class="detail-pricing">
      <span>سعر البيع: ${AdminUI.formatMoney(r.price)}</span>
      <span>الربح: ${AdminUI.formatMoney(r.margin)}</span>
      <span>مقترح FC: ${r.suggested_price_fc != null ? AdminUI.formatMoney(r.suggested_price_fc) : "—"}</span>
      <span>مقترح TC: ${r.suggested_price_tc != null ? AdminUI.formatMoney(r.suggested_price_tc) : "—"}</span>
      <span>مستخدمة في: ${usedIn}</span>
    </div>`;
}

function bindActions(root) {
  root.querySelectorAll("[data-expand]").forEach((btn) => {
    btn.addEventListener("click", () => toggleDetails(btn.getAttribute("data-expand")));
  });
  root.querySelectorAll("[data-edit]").forEach((btn) => {
    btn.addEventListener("click", () => startEdit(btn.getAttribute("data-edit")));
  });
  root.querySelectorAll("[data-cost]").forEach((btn) => {
    btn.addEventListener("click", () => selectRecipe(btn.getAttribute("data-cost")));
  });
  root.querySelectorAll("[data-pdf]").forEach((btn) => {
    btn.addEventListener("click", () => downloadRecipePdf(btn.getAttribute("data-pdf")));
  });
  root.querySelectorAll("[data-archive]").forEach((btn) => {
    btn.addEventListener("click", () => archiveRecipe(btn.getAttribute("data-archive")));
  });
}

function renderRecipes() {
  if (!recipes.length) {
    $("recipesBody").innerHTML = `<tr><td colspan="11" class="empty">لا توجد وصفات</td></tr>`;
    $("recipesCards").innerHTML = `<div class="empty">لا توجد وصفات</div>`;
    return;
  }
  $("recipesBody").innerHTML = recipes.map((r) => {
    const typeLabel = r.recipe_type === "prep" ? "تحضير" : "مبيعة";
    const statusLabel = r.status === "archived" ? "مؤرشفة" : r.status === "suspended" ? "موقوفة" : "نشطة";
    const open = expanded.has(r.id);
    const detailRow = open
      ? `<tr class="detail-row" data-detail="${r.id}"><td colspan="11">${detailHtml(r)}</td></tr>`
      : "";
    return `<tr data-id="${r.id}">
      <td>${escapeHtml(r.name)}</td>
      <td>${typeLabel}</td>
      <td>${statusLabel}</td>
      <td>${AdminUI.formatMoney(r.price)}</td>
      <td>${AdminUI.formatMoney(r.food_cost)}</td>
      <td>${AdminUI.formatMoney(r.pack_cost)}</td>
      <td>${AdminUI.formatMoney(r.computed_cost)}</td>
      <td>${r.fc_pct}%</td>
      <td>${r.tc_pct}%</td>
      <td>${AdminUI.formatMoney(r.margin)}</td>
      <td>${actionButtons(r)}</td>
    </tr>${detailRow}`;
  }).join("");

  $("recipesCards").innerHTML = recipes.map((r) => {
    const typeLabel = r.recipe_type === "prep" ? "تحضير" : "مبيعة";
    const statusLabel = r.status === "archived" ? "مؤرشفة" : r.status === "suspended" ? "موقوفة" : "نشطة";
    const open = expanded.has(r.id);
    return `<div class="card" data-id="${r.id}">
      <div class="card-head"><strong>${escapeHtml(r.name)}</strong><span class="badge">${typeLabel}</span><span class="badge">${statusLabel}</span></div>
      <div class="card-metrics">
        <span>السعر: ${AdminUI.formatMoney(r.price)}</span>
        <span>التكلفة: ${AdminUI.formatMoney(r.computed_cost)}</span>
        <span>FC%: ${r.fc_pct}%</span>
        <span>TC%: ${r.tc_pct}%</span>
        <span>الربح: ${AdminUI.formatMoney(r.margin)}</span>
      </div>
      <div class="card-actions">${actionButtons(r)}</div>
      ${open ? `<div class="card-detail" data-detail="${r.id}">${detailHtml(r)}</div>` : ""}
    </div>`;
  }).join("");

  bindActions($("recipesBody"));
  bindActions($("recipesCards"));
}

async function toggleDetails(id) {
  if (expanded.has(id)) {
    expanded.delete(id);
    renderRecipes();
    return;
  }
  expanded.add(id);
  renderRecipes();
  if (!details.has(id)) {
    const res = await AdminUI.api("GET", `/api/recipes/${id}`);
    if (res.ok && res.data && res.data.recipe) details.set(id, res.data.recipe);
    else showMsg(res.error || "فشل تحميل التفاصيل", "error");
    renderRecipes();
  }
}

async function downloadRecipePdf(id) {
  const token = localStorage.getItem("access_token");
  try {
    const res = await fetch(`/api/recipes/${id}/pdf`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      showMsg("فشل تصدير PDF", "error");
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
    showMsg("تم تصدير PDF", "success");
  } catch (err) {
    showMsg("فشل تصدير PDF", "error");
  }
}

function setView(mode) {
  viewMode = mode === "cards" ? "cards" : "table";
  $("recipesTableWrap").classList.toggle("hidden", viewMode !== "table");
  $("recipesCards").classList.toggle("hidden", viewMode !== "cards");
  $("viewTable").setAttribute("aria-pressed", String(viewMode === "table"));
  $("viewCards").setAttribute("aria-pressed", String(viewMode === "cards"));
}

function openRecipeModal() {
  $("recipeModal").classList.remove("hidden");
  const first = $("recipeForm").elements.namedItem("name");
  if (first) first.focus();
}

function closeRecipeModal() {
  $("recipeModal").classList.add("hidden");
}

function startEdit(id) {
  const r = recipes.find((x) => x.id === id);
  if (!r) return;
  const f = $("recipeForm");
  const field = (name) => formField(f, name);
  field("id").value = id;
  field("name").value = r.name || "";
  field("recipe_type").value = r.recipe_type || "sold";
  field("category_id").value = r.category_id || "";
  field("price").value = r.price || 0;
  field("waste_rate_pct").value = r.waste_rate_pct || 0;
  field("extra_labor").value = r.extra_labor || 0;
  field("extra_overhead").value = r.extra_overhead || 0;
  field("status").value = r.status || "active";
  openRecipeModal();
  showMsg("تعديل: " + r.name, "success");
}

async function archiveRecipe(id) {
  if (!confirm("أرشفة هذه الوصفة؟")) return;
  const res = await AdminUI.api("DELETE", `/api/recipes/${id}`);
  if (!res.ok) return showMsg(res.error || "فشل", "error");
  showMsg("تمت الأرشفة", "success");
  if (selectedId === id) selectedId = null;
  details.delete(id);
  expanded.delete(id);
  await loadRecipes();
}

$("recipeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const field = (name) => formField(f, name);
  const payload = {
    name: field("name").value.trim(),
    recipe_type: field("recipe_type").value,
    category_id: field("category_id").value || null,
    price: Number(field("price").value) || 0,
    waste_rate_pct: Number(field("waste_rate_pct").value) || 0,
    extra_labor: Number(field("extra_labor").value) || 0,
    extra_overhead: Number(field("extra_overhead").value) || 0,
    status: field("status").value,
  };
  let res;
  if (field("id").value) {
    res = await AdminUI.api("PATCH", `/api/recipes/${field("id").value}`, payload);
  } else {
    res = await AdminUI.api("POST", "/api/recipes", payload);
  }
  if (!res.ok) return showMsg(res.error || "فشل", "error");
  showMsg("تم الحفظ", "success");
  f.reset();
  field("id").value = "";
  closeRecipeModal();
  await loadRecipes();
  if (res.data && res.data.recipe) {
    selectedId = res.data.recipe.id;
    await selectRecipe(selectedId);
  }
});

$("resetRecipeForm").addEventListener("click", () => {
  const f = $("recipeForm");
  f.reset();
  formField(f, "id").value = "";
  closeRecipeModal();
});

$("btnAddRecipe").addEventListener("click", () => {
  const f = $("recipeForm");
  f.reset();
  formField(f, "id").value = "";
  openRecipeModal();
});

$("closeRecipeModal").addEventListener("click", closeRecipeModal);
$("recipeModal").addEventListener("click", (e) => {
  if (e.target === $("recipeModal")) closeRecipeModal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("recipeModal").classList.contains("hidden")) closeRecipeModal();
});

$("viewTable").addEventListener("click", () => setView("table"));
$("viewCards").addEventListener("click", () => setView("cards"));

$("targetsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const res = await AdminUI.api("PATCH", "/api/recipes/targets", {
    fc_pct: Number(formField(f, "fc_pct").value),
    tc_pct: Number(formField(f, "tc_pct").value),
  });
  if (!res.ok) return showMsg(res.error || "فشل", "error");
  showMsg("تم حفظ الأهداف", "success");
  await loadTargets();
  await loadRecipes();
});

$("applyFilters").addEventListener("click", loadRecipes);
$("fSearch").addEventListener("input", updateFilterBadge);
["fType", "fStatus", "fAlert", "fCategory", "fIngredient"].forEach((id) => {
  $(id).addEventListener("change", () => {
    updateFilterBadge();
    loadRecipes();
  });
});

async function selectRecipe(id) {
  selectedId = id;
  $("usageMenuItem").value = id;
  // sub-recipe options: all recipes except selected
  const opts = recipes
    .filter((r) => r.id !== id)
    .map((r) => `<option value="${r.id}">${escapeHtml(r.name)}</option>`)
    .join("");
  $("usageSub").innerHTML = `<option value="">—</option>${opts}`;

  const res = await AdminUI.api("GET", `/api/recipes/${id}/cost`);
  if (!res.ok) return showMsg(res.error || "فشل", "error");
  const cost = res.data.cost;
  const t = res.data.targets || targets;
  targets = t;
  $("costKpis").innerHTML = `
    <div class="kpi"><div class="label">تكلفة الطعام</div><div class="value">${AdminUI.formatMoney(cost.food_cost)}</div></div>
    <div class="kpi"><div class="label">التغليف</div><div class="value">${AdminUI.formatMoney(cost.pack_cost)}</div></div>
    <div class="kpi"><div class="label">الهدر والإضافي</div><div class="value">${AdminUI.formatMoney(cost.extras)}</div></div>
    <div class="kpi"><div class="label">التكلفة</div><div class="value">${AdminUI.formatMoney(cost.computed_cost)}</div></div>
    <div class="kpi"><div class="label">Food Cost %</div><div class="value">${cost.fc_pct}% (هدف ${t.fc_pct}%)</div></div>
    <div class="kpi"><div class="label">Total Cost %</div><div class="value">${cost.tc_pct}% (هدف ${t.tc_pct}%)</div></div>
    <div class="kpi"><div class="label">الربح</div><div class="value">${AdminUI.formatMoney(cost.margin)}</div></div>
    <div class="kpi"><div class="label">سعر مقترح (FC)</div><div class="value">${cost.suggested_price_fc ? AdminUI.formatMoney(cost.suggested_price_fc) : "—"}</div></div>
    <div class="kpi"><div class="label">سعر مقترح (TC)</div><div class="value">${cost.suggested_price_tc ? AdminUI.formatMoney(cost.suggested_price_tc) : "—"}</div></div>
  `;
  // used in
  const detail = await AdminUI.api("GET", `/api/recipes/${id}`);
  if (detail.ok && detail.data.recipe) {
    details.set(id, detail.data.recipe);
  }
  if (detail.ok && detail.data.recipe && detail.data.recipe.used_in) {
    const names = detail.data.recipe.used_in.map((u) => escapeHtml(u.name)).join("، ");
    $("usedIn").textContent = names ? "مستخدمة في: " + names : "غير مستخدمة في وصفات أخرى.";
  }
  // lines
  const lines = (detail.ok && detail.data.recipe && detail.data.recipe.lines) || [];
  const body = $("usageBody");
  body.innerHTML = lines.length
    ? lines.map((l) => `<tr>
        <td>${escapeHtml(l.name)}</td>
        <td>${AdminUI.money(l.qty_per_unit)}</td>
        <td>${escapeHtml(l.unit || "—")}</td>
        <td>—</td>
        <td>—</td>
        <td><button class="btn btn-sm btn-danger" data-del="${l.id}">حذف</button></td>
      </tr>`).join("")
    : `<tr><td colspan="6" class="empty">لا توجد مكونات</td></tr>`;

  body.querySelectorAll("[data-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("حذف هذا المكون؟")) return;
      const r = await AdminUI.api("DELETE", `/api/inventory/usage/${btn.getAttribute("data-del")}`);
      if (!r.ok) return showMsg(r.error || "فشل", "error");
      showMsg("تم الحذف", "success");
      details.delete(id);
      await selectRecipe(id);
      await loadRecipes();
    });
  });
}

$("usageForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target).entries());
  const invId = data.inventory_item_id || "";
  const subId = data.sub_menu_item_id || "";
  if (!data.menu_item_id || (!invId && !subId) || (invId && subId)) {
    return showMsg("اختر مكونًا أو وصفة فرعية", "error");
  }
  const qty = Number(data.qty_per_unit);
  if (!Number.isFinite(qty) || qty <= 0) {
    return showMsg("كمية غير صالحة", "error");
  }
  const payload = { menu_item_id: data.menu_item_id, qty_per_unit: qty, group_type: data.group_type || "food" };
  if (subId) payload.sub_menu_item_id = subId;
  else payload.inventory_item_id = invId;
  const res = await AdminUI.api("POST", "/api/inventory/usage", payload);
  if (!res.ok) return showMsg(res.error || "فشل", "error");
  showMsg("تم الإضافة", "success");
  e.target.reset();
  $("usageMenuItem").value = selectedId;
  details.delete(selectedId);
  await selectRecipe(selectedId);
  await loadRecipes();
});

document.addEventListener("DOMContentLoaded", async () => {
  await loadCategories();
  await loadTargets();
  await loadInventory();
  const ingredientParam = new URLSearchParams(window.location.search).get("ingredient_id");
  if (ingredientParam) $("fIngredient").value = ingredientParam;
  await loadRecipes();
  setView("table");
});

window.addEventListener("storage", (e) => {
  if (e.key === "rman-inv-unit-cost") loadRecipes();
});
