"use strict";

const $ = (id) => document.getElementById(id);

let categories = [];
let sortField = "name";
let sortDir = "asc";
let activeKpiFilter = "";

async function loadCategories() {
  const res = await AdminUI.api("GET", "/api/inventory/categories");
  categories = (res.data && res.data.categories) || [];
  renderFormCategories();
  renderFilterCategories();
}

function renderFilterCategories() {
  const opts = categories.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("");
  $("fCategory").innerHTML = `<option value="">الكل</option>${opts}`;
}

function renderFormCategories() {
  const type = document.querySelector('[name="material_type"]')?.value || "food";
  const filtered = categories.filter((c) => !c.material_type || c.material_type === type);
  const opts = filtered.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("");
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
    ["إجمالي", k.total, "total"],
    ["نشطة", k.active, "active"],
    ["أقل من الحد", k.low_stock, "low"],
    ["رصيد صفر", k.zero_stock, "zero"],
    ["قيمة المخزون", Number(k.total_value || 0).toFixed(2), "value"],
  ];
  $("kpiCards").innerHTML = cards.map(([l, v, key]) => {
    const cls = key === "value" ? "kpi display-only" : "kpi";
    const active = activeKpiFilter === key ? " active-filter" : "";
    return `<div class="${cls}${active}" data-kpi="${key}"><div class="label">${l}</div><div class="value">${escapeHtml(String(v))}</div></div>`;
  }).join("");
  $("kpiCards").querySelectorAll("[data-kpi]").forEach((el) => {
    el.addEventListener("click", () => {
      const key = el.getAttribute("data-kpi");
      if (key === "value") return;
      activeKpiFilter = activeKpiFilter === key ? "" : key;
      if (key === "low") $("fAlert").value = "low";
      else if (key === "zero") $("fAlert").value = "zero";
      else $("fAlert").value = "";
      loadMaterials();
      loadKpi();
    });
  });
}

function filterBadgeCount() {
  let c = 0;
  if ($("fSearch").value.trim()) c++;
  if ($("fType").value) c++;
  if ($("fStatus").value && $("fStatus").value !== "") c++;
  if ($("fCategory").value) c++;
  if ($("fAlert").value) c++;
  $("filterBadge").textContent = c;
}

async function loadMaterials() {
  filterBadgeCount();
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
  params.set("sort", sortField);
  params.set("order", sortDir);

  const res = await AdminUI.api("GET", "/api/inventory?" + params.toString());
  const items = (res.data && res.data.items) || [];

  $("emptyState").classList.toggle("hidden", items.length > 0 || q || mt || cat || alert);
  $("emptyFilter").classList.toggle("hidden", !(items.length === 0 && (q || mt || cat || alert)));

  if (!items.length) {
    $("materialsBody").innerHTML = "";
    return;
  }

  $("materialsBody").innerHTML = items.map((it) => {
    const tags = [];
    if (it.sku) tags.push(`<span class="badge">${escapeHtml(it.sku)}</span>`);
    if (it.material_type) tags.push(`<span class="badge">${escapeHtml(it.material_type)}</span>`);
    const catName = categories.find((c) => c.id === it.category_id)?.name || "—";
    const statusBadge = it.status === "archived" ? "مؤرشفة" : it.status === "suspended" ? "موقوفة" : "نشطة";
    const stock = (it.total_stock != null ? it.total_stock : 0);
    const rowClass = it.status !== "active" ? "dimmed" : "";
    const dot = stock <= 0 ? '<span class="dot dot-red" title="رصيد صفر" aria-label="رصيد صفر"></span>' : (it.min_quantity > 0 && stock <= it.min_quantity ? '<span class="dot dot-amber" title="أقل من الحد" aria-label="أقل من الحد"></span>' : "");
    return `<tr class="${rowClass}">
      <td>${dot}${escapeHtml(it.name)} ${tags.join("")}</td>
      <td>${escapeHtml(catName)}</td>
      <td>${escapeHtml(it.purchase_unit || "—")}</td>
      <td>${AdminUI.money(it.purchase_price ?? it.unit_cost)}</td>
      <td>${escapeHtml(it.unit)}</td>
      <td>${Number(it.usage_unit_cost || 0).toFixed(4)}</td>
      <td>${escapeHtml(String(it.yield_pct))}</td>
      <td>${statusBadge}</td>
      <td>${Number(stock).toFixed(3)}</td>
      <td>${escapeHtml(String(it.estimated_monthly_usage || 0))}</td>
      <td>
        <div class="menu">
          <button class="btn btn-sm btn-secondary" data-menu="${it.id}">⋯</button>
          <div class="menu-panel hidden" id="menu-${it.id}">
            <button data-edit="${it.id}">تعديل</button>
            <button data-delete="${it.id}">حذف</button>
            ${it.status !== "archived" ? `<button data-archive="${it.id}">أرشفة</button>` : ""}
          </div>
        </div>
      </td>
    </tr>`;
  }).join("");

  $("materialsBody").querySelectorAll("[data-menu]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-menu");
      const panel = $("menu-" + id);
      panel.classList.toggle("hidden");
    });
  });
  $("materialsBody").querySelectorAll("[data-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-edit");
      startEdit(id, items);
      document.querySelectorAll(".menu-panel").forEach((p) => p.classList.add("hidden"));
    });
  });
  $("materialsBody").querySelectorAll("[data-archive]").forEach((btn) => {
    btn.addEventListener("click", () => {
      archiveItem(btn.getAttribute("data-archive"));
      document.querySelectorAll(".menu-panel").forEach((p) => p.classList.add("hidden"));
    });
  });
  $("materialsBody").querySelectorAll("[data-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      deleteItem(btn.getAttribute("data-delete"));
      document.querySelectorAll(".menu-panel").forEach((p) => p.classList.add("hidden"));
    });
  });
}

function startEdit(id, items) {
  const it = items.find((x) => x.id === id);
  if (!it) return;
  const form = $("materialForm");
  form.id.value = id;
  form.name.value = it.name || "";
  form.sku.value = it.sku || "";
  form.material_type.value = it.material_type || "food";
  renderFormCategories();
  form.category_id.value = it.category_id || "";
  form.unit.value = it.unit || "pcs";
  form.purchase_unit.value = it.purchase_unit || "";
  form.unit_cost.value = it.purchase_price ?? it.unit_cost ?? 0;
  form.conversion_factor.value = it.conversion_factor || 1;
  form.yield_pct.value = it.yield_pct || 100;
  form.status.value = it.status || "active";
  form.estimated_monthly_usage.value = it.estimated_monthly_usage || 0;
  form.supplier.value = it.supplier || "";
  updatePreview();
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

async function deleteItem(id) {
  if (!confirm("حذف هذه الخامة؟")) return;
  try {
    const r = await AdminUI.api("DELETE", `/api/inventory/${id}`);
    if (!r.ok) throw new Error(r.error);
    showMsg("تم الحذف", "success");
    await loadMaterials();
    await loadKpi();
  } catch (e) {
    showMsg(e.message || "فشل", "error");
  }
}

function isVegetableOil(name) {
  const n = String(name || "").toLowerCase();
  return /زيت|oil/.test(n);
}

function oilDensityApplies(form) {
  const pu = form.purchase_unit.value || form.unit.value;
  const u = form.unit.value;
  return isVegetableOil(form.name.value) && pu === "l" && u === "g";
}

function maybeOilDensity() {
  const form = $("materialForm");
  if (!oilDensityApplies(form)) return;
  const cur = Number(form.conversion_factor.value);
  if (!cur || cur === 1) {
    form.conversion_factor.value = 921;
  }
}

function updatePreview() {
  const form = $("materialForm");
  const pu = form.purchase_unit.value || form.unit.value;
  const cf = Number(form.conversion_factor.value) || 1;
  const cost = Number(form.unit_cost.value) || 0;
  const usagePrice = cf > 0 ? cost / cf : 0;
  let text = `معامل التحويل: ${cf} ${pu} → ${form.unit.value} | تكلفة الاستخدام: ${usagePrice.toFixed(4)}`;
  if (oilDensityApplies(form)) {
    text += " (تقريبي: كثافة 0.921)";
  }
  $("preview").textContent = text;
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
    renderFormCategories();
    updatePreview();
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
  renderFormCategories();
  updatePreview();
});

$("applyFilters").addEventListener("click", loadMaterials);
$("fSearch").addEventListener("input", () => { filterBadgeCount(); });
$("filtersToggle").addEventListener("click", () => {
  const p = $("filtersPanel");
  p.open = !p.open;
});

document.querySelector('[name="material_type"]').addEventListener("change", () => {
  renderFormCategories();
  updatePreview();
});
document.querySelector('[name="name"]').addEventListener("input", () => { maybeOilDensity(); updatePreview(); });
document.querySelector('[name="unit"]').addEventListener("change", () => { maybeOilDensity(); updatePreview(); });
document.querySelector('[name="purchase_unit"]').addEventListener("change", () => { maybeOilDensity(); updatePreview(); });
document.querySelector('[name="conversion_factor"]').addEventListener("input", updatePreview);
document.querySelector('[name="unit_cost"]').addEventListener("input", updatePreview);

document.querySelectorAll("th[data-sort]").forEach((th) => {
  th.addEventListener("click", () => {
    const f = th.getAttribute("data-sort");
    if (sortField === f) sortDir = sortDir === "asc" ? "desc" : "asc";
    else { sortField = f; sortDir = "asc"; }
    loadMaterials();
  });
});

$("btnImport").addEventListener("click", () => { showMsg("استيراد Excel: قيد التطوير", "error"); });
$("btnPurchases").addEventListener("click", () => { window.location.href = "/purchases.html"; });
$("btnAdd").addEventListener("click", () => { document.getElementById("materialForm").scrollIntoView({ behavior: "smooth" }); });

document.addEventListener("DOMContentLoaded", async () => {
  await loadCategories();
  await loadKpi();
  await loadMaterials();
  updatePreview();
});
