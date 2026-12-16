"use strict";

const $ = (id) => document.getElementById(id);

let categories = [];
let editingId = null;

async function loadCategories() {
  const res = await AdminUI.api("GET", "/api/inventory/categories");
  categories = (res.data && res.data.categories) || [];
  const opts = categories.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("");
  $("fCategory").innerHTML = `<option value="">الكل</option>${opts}`;
  $("formCategory").innerHTML = `<option value="">—</option>${opts}`;
}

function showMsg(text, kind) {
  const el = $("msg");
  el.textContent = text;
  el.className = "alert show " + (kind === "error" ? "alert-error" : "alert-success");
  setTimeout(() => (el.className = "alert"), 3000);
}

async function loadKpi() {
  const res = await AdminUI.api("GET", "/api/inventory/materials/kpi");
  const k = (res.data) || {};
  const cards = [
    ["إجمالي", k.total],
    ["نشطة", k.active],
    ["مؤرشفة", k.archived],
    ["موقوفة", k.suspended],
    ["أقل من الحد", k.low_stock],
    ["رصيد صفر", k.zero_stock],
    ["قيمة المخزون", (k.total_value || 0).toFixed(2)],
  ];
  $("kpiCards").innerHTML = cards.map(([l, v]) => `<div class="kpi"><div class="label">${l}</div><div class="value">${escapeHtml(String(v))}</div></div>`).join("");
}

async function loadMaterials() {
  const params = new URLSearchParams();
  const q = $("fSearch").value.trim();
  if (q) params.set("q", q);
  const mt = $("fType").value;
  if (mt) params.set("material_type", mt);
  const st = $("fStatus").value;
  if (st) params.set("status", st);
  const cat = $("fCategory").value;
  if (cat) params.set("category_id", cat);
  const alert = $("fAlert").value;
  if (alert) params.set("alert", alert);
  const sort = $("fSort").value;
  if (sort) params.set("sort", sort);
  const order = $("fOrder").value;
  if (order) params.set("order", order);

  const res = await AdminUI.api("GET", "/api/inventory?" + params.toString());
  const items = (res.data && res.data.items) || [];
  if (!items.length) {
    $("materialsBody").innerHTML = `<tr><td colspan="12" class="empty">لا توجد خامات</td></tr>`;
    return;
  }
  $("materialsBody").innerHTML = items.map((it) => {
    const tags = [];
    if (it.sku) tags.push(`<span class="badge">${escapeHtml(it.sku)}</span>`);
    if (it.material_type) tags.push(`<span class="badge">${escapeHtml(it.material_type)}</span>`);
    const catName = categories.find((c) => c.id === it.category_id)?.name || "—";
    const statusBadge = it.status === "archived" ? "مؤرشفة" : it.status === "suspended" ? "موقوفة" : "نشطة";
    const stock = (it.total_stock != null ? it.total_stock : 0);
    return `<tr>
      <td>${escapeHtml(it.name)} ${tags.join("")}</td>
      <td>${escapeHtml(it.material_type || "—")}</td>
      <td>${escapeHtml(catName)}</td>
      <td>${escapeHtml(it.purchase_unit || "—")}</td>
      <td>${AdminUI.money(it.purchase_price)}</td>
      <td>${escapeHtml(it.unit)}</td>
      <td>${AdminUI.money(it.usage_unit_cost)}</td>
      <td>${escapeHtml(String(it.yield_pct))}</td>
      <td>${statusBadge}</td>
      <td>${escapeHtml(String(stock))}</td>
      <td>${escapeHtml(String(it.estimated_monthly_usage || 0))}</td>
      <td>
        <button class="btn btn-sm btn-secondary" data-edit="${it.id}">تعديل</button>
        ${it.status !== "archived" ? `<button class="btn btn-sm" data-archive="${it.id}">أرشفة</button>` : ""}
      </td>
    </tr>`;
  }).join("");

  $("materialsBody").querySelectorAll("[data-edit]").forEach((btn) => {
    btn.addEventListener("click", () => startEdit(btn.getAttribute("data-edit"), items));
  });
  $("materialsBody").querySelectorAll("[data-archive]").forEach((btn) => {
    btn.addEventListener("click", () => archiveItem(btn.getAttribute("data-archive")));
  });
}

function startEdit(id, items) {
  const it = items.find((x) => x.id === id);
  if (!it) return;
  editingId = id;
  const form = $("materialForm");
  form.id.value = id;
  form.name.value = it.name || "";
  form.sku.value = it.sku || "";
  form.material_type.value = it.material_type || "food";
  form.category_id.value = it.category_id || "";
  form.unit.value = it.unit || "pcs";
  form.purchase_unit.value = it.purchase_unit || "";
  form.unit_cost.value = it.purchase_price || 0;
  form.conversion_factor.value = it.conversion_factor || 1;
  form.yield_pct.value = it.yield_pct || 100;
  form.status.value = it.status || "active";
  form.estimated_monthly_usage.value = it.estimated_monthly_usage || 0;
  form.supplier.value = it.supplier || "";
  showMsg("تعديل: " + it.name, "success");
}

async function archiveItem(id) {
  if (!confirm("أرشفة هذه الخامة؟")) return;
  try {
    const r = await AdminUI.api("PATCH", `/api/inventory/${id}`, { status: "archived" });
    if (!r.ok) throw new Error(r.error);
    showMsg("تمت الأرشفة", "success");
    await loadMaterials();
    await loadKpi();
  } catch (e) {
    showMsg(e.message || "فشل", "error");
  }
}

$("materialForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const payload = {
    name: form.name.value.trim(),
    sku: form.sku.value.trim() || null,
    material_type: form.material_type.value,
    category_id: form.category_id.value || null,
    unit: form.unit.value,
    purchase_unit: form.purchase_unit.value || null,
    unit_cost: Number(form.unit_cost.value) || 0,
    conversion_factor: Number(form.conversion_factor.value) || 1,
    yield_pct: Number(form.yield_pct.value) || 100,
    status: form.status.value,
    estimated_monthly_usage: Number(form.estimated_monthly_usage.value) || 0,
    supplier: form.supplier.value.trim() || null,
  };
  try {
    let r;
    if (form.id.value) {
      r = await AdminUI.api("PATCH", `/api/inventory/${form.id.value}`, payload);
      if (!r.ok) throw new Error(r.error);
      showMsg("تم التحديث", "success");
    } else {
      r = await AdminUI.api("POST", "/api/inventory", payload);
      if (!r.ok) throw new Error(r.error);
      showMsg("تم الإضافة", "success");
    }
    form.reset();
    form.id.value = "";
    editingId = null;
    await loadMaterials();
    await loadKpi();
  } catch (err) {
    showMsg(err.message || "فشل", "error");
  }
});

$("resetForm").addEventListener("click", () => {
  const form = $("materialForm");
  form.reset();
  form.id.value = "";
  editingId = null;
});

$("applyFilters").addEventListener("click", loadMaterials);

document.addEventListener("DOMContentLoaded", async () => {
  await loadCategories();
  await loadKpi();
  await loadMaterials();
});
