"use strict";

const AdminUI = window.AdminUI;
const $ = (id) => document.getElementById(id);

let recipes = [];
let categories = [];
let inventory = [];
let targets = { fc_pct: 30, tc_pct: 35 };
let selectedId = null;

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
}

async function loadTargets() {
  const res = await AdminUI.api("GET", "/api/recipes/targets");
  if (res.ok && res.data && res.data.targets) {
    targets = res.data.targets;
    const f = $("targetsForm");
    f.fc_pct.value = targets.fc_pct;
    f.tc_pct.value = targets.tc_pct;
  }
}

async function loadInventory() {
  const res = await AdminUI.api("GET", "/api/inventory");
  inventory = (res.data && res.data.items) || [];
  const opts = inventory.map((i) => `<option value="${i.id}">${escapeHtml(i.name)} (${escapeHtml(i.unit)})</option>`).join("");
  $("usageIngredient").innerHTML = `<option value="">—</option>${opts}`;
}

async function loadRecipes() {
  const params = new URLSearchParams();
  const q = $("fSearch").value.trim();
  if (q) params.set("q", q);
  const type = $("fType").value;
  if (type) params.set("type", type);
  const status = $("fStatus").value;
  if (status) params.set("status", status);
  const alert = $("fAlert").value;
  if (alert) params.set("alert", alert);

  const res = await AdminUI.api("GET", "/api/recipes?" + params.toString());
  recipes = (res.data && res.data.recipes) || [];
  if (res.data && res.data.targets) targets = res.data.targets;
  renderRecipes();
}

function renderRecipes() {
  const body = $("recipesBody");
  if (!recipes.length) {
    body.innerHTML = `<tr><td colspan="11" class="empty">لا توجد وصفات</td></tr>`;
    return;
  }
  body.innerHTML = recipes.map((r) => {
    const typeLabel = r.recipe_type === "prep" ? "تحضير" : "مبيعة";
    const statusLabel = r.status === "archived" ? "مؤرشفة" : r.status === "suspended" ? "موقوفة" : "نشطة";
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
      <td>
        <button class="btn btn-sm btn-secondary" data-edit="${r.id}">تعديل</button>
        <button class="btn btn-sm" data-cost="${r.id}">تكلفة</button>
        ${r.status !== "archived" ? `<button class="btn btn-sm" data-archive="${r.id}">أرشفة</button>` : ""}
      </td>
    </tr>`;
  }).join("");

  body.querySelectorAll("[data-edit]").forEach((btn) => {
    btn.addEventListener("click", () => startEdit(btn.getAttribute("data-edit")));
  });
  body.querySelectorAll("[data-cost]").forEach((btn) => {
    btn.addEventListener("click", () => selectRecipe(btn.getAttribute("data-cost")));
  });
  body.querySelectorAll("[data-archive]").forEach((btn) => {
    btn.addEventListener("click", () => archiveRecipe(btn.getAttribute("data-archive")));
  });
}

function startEdit(id) {
  const r = recipes.find((x) => x.id === id);
  if (!r) return;
  const f = $("recipeForm");
  f.id.value = id;
  f.name.value = r.name || "";
  f.recipe_type.value = r.recipe_type || "sold";
  f.category_id.value = r.category_id || "";
  f.price.value = r.price || 0;
  f.waste_rate_pct.value = r.waste_rate_pct || 0;
  f.extra_labor.value = r.extra_labor || 0;
  f.extra_overhead.value = r.extra_overhead || 0;
  f.status.value = r.status || "active";
  showMsg("تعديل: " + r.name, "success");
}

async function archiveRecipe(id) {
  if (!confirm("أرشفة هذه الوصفة؟")) return;
  const res = await AdminUI.api("DELETE", `/api/recipes/${id}`);
  if (!res.ok) return showMsg(res.error || "فشل", "error");
  showMsg("تمت الأرشفة", "success");
  if (selectedId === id) selectedId = null;
  await loadRecipes();
}

$("recipeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const payload = {
    name: f.name.value.trim(),
    recipe_type: f.recipe_type.value,
    category_id: f.category_id.value || null,
    price: Number(f.price.value) || 0,
    waste_rate_pct: Number(f.waste_rate_pct.value) || 0,
    extra_labor: Number(f.extra_labor.value) || 0,
    extra_overhead: Number(f.extra_overhead.value) || 0,
    status: f.status.value,
  };
  let res;
  if (f.id.value) {
    res = await AdminUI.api("PATCH", `/api/recipes/${f.id.value}`, payload);
  } else {
    res = await AdminUI.api("POST", "/api/recipes", payload);
  }
  if (!res.ok) return showMsg(res.error || "فشل", "error");
  showMsg("تم الحفظ", "success");
  f.reset();
  f.id.value = "";
  await loadRecipes();
  if (res.data && res.data.recipe) {
    selectedId = res.data.recipe.id;
    await selectRecipe(selectedId);
  }
});

$("resetRecipeForm").addEventListener("click", () => {
  const f = $("recipeForm");
  f.reset();
  f.id.value = "";
});

$("targetsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const res = await AdminUI.api("PATCH", "/api/recipes/targets", {
    fc_pct: Number(f.fc_pct.value),
    tc_pct: Number(f.tc_pct.value),
  });
  if (!res.ok) return showMsg(res.error || "فشل", "error");
  showMsg("تم حفظ الأهداف", "success");
  await loadTargets();
  await loadRecipes();
});

$("applyFilters").addEventListener("click", loadRecipes);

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
  await selectRecipe(selectedId);
  await loadRecipes();
});

document.addEventListener("DOMContentLoaded", async () => {
  await loadCategories();
  await loadTargets();
  await loadInventory();
  await loadRecipes();
});

window.addEventListener("storage", (e) => {
  if (e.key === "rman-inv-unit-cost") loadRecipes();
});
