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
    ["قيمة المخزون", AdminUI.formatMoney(k.total_value), "value"],
  ];
  $("kpiCards").innerHTML = cards.map(([l, v, key]) => {
    const cls = key === "value" ? "kpi display-only" : "kpi";
    const active = activeKpiFilter === key ? " active-filter" : "";
    const attrs = key === "value"
      ? ""
      : ` role="button" tabindex="0" aria-pressed="${activeKpiFilter === key}" aria-label="${escapeHtml(l)}: ${escapeHtml(String(v))}"`;
    return `<div class="${cls}${active}" data-kpi="${key}"${attrs}><div class="label">${l}</div><div class="value">${escapeHtml(String(v))}</div></div>`;
  }).join("");
  $("kpiCards").querySelectorAll("[data-kpi]").forEach((el) => {
    const key = el.getAttribute("data-kpi");
    if (key === "value") return;
    const activate = () => {
      activeKpiFilter = activeKpiFilter === key ? "" : key;
      if (key === "low") $("fAlert").value = "low";
      else if (key === "zero") $("fAlert").value = "zero";
      else $("fAlert").value = "";
      loadMaterials();
      loadKpi();
    };
    el.addEventListener("click", activate);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activate();
      }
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

function planCoverDays() {
  const n = Number($("planCoverDays").value);
  if (!Number.isInteger(n) || n < 1 || n > 90) return null;
  return n;
}

async function loadPurchasePlan() {
  const body = $("planBody");
  if (!body) return;
  const days = planCoverDays();
  if (!days) {
    showMsg(t("inv_sug_cover_days_invalid"), "error");
    return;
  }
  const res = await AdminUI.api("GET", `/api/inventory/suggestions?cover_days=${days}`);
  if (!res.ok) {
    showMsg(res.error || "فشل", "error");
    return;
  }
  const data = res.data || {};
  const items = data.items || [];
  $("planTotal").textContent = `${t("inv_sug_total_cost")}: ${AdminUI.formatMoney(data.total_estimated_cost)}`;
  $("planOrder").disabled = items.length === 0;
  body.innerHTML = items.length
    ? items.map((row) => `<tr>
        <td>${escapeHtml(row.name)}</td>
        <td>${escapeHtml(row.branch_name || "—")}</td>
        <td>${Number(row.current_stock || 0).toFixed(3)}</td>
        <td>${Number(row.avg_daily_usage || 0).toFixed(2)}</td>
        <td>${row.days_remaining == null ? "—" : escapeHtml(String(row.days_remaining))}</td>
        <td>${Number(row.on_order || 0).toFixed(3)}</td>
        <td><strong>${escapeHtml(String(row.suggested_qty))}</strong> ${escapeHtml(row.unit || "")}</td>
        <td>${escapeHtml(row.supplier || "—")}</td>
        <td>${AdminUI.formatMoney(row.estimated_cost)}</td>
        <td>${escapeHtml(t(row.priority === "high" ? "inv_sug_high" : "inv_sug_normal"))}</td>
      </tr>`).join("")
    : `<tr><td colspan="10" class="empty">${escapeHtml(t("inv_sug_none"))}</td></tr>`;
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
      <td>${escapeHtml(it.purchase_unit || "—")}${it.pack_size ? ` ×${escapeHtml(String(it.pack_size))}` : ""}</td>
      <td>${AdminUI.formatMoney(it.purchase_price ?? it.unit_cost)}</td>
      <td>${escapeHtml(it.unit)}</td>
      <td>${Number(it.usage_unit_cost || 0).toFixed(4)}</td>
      <td>${escapeHtml(String(it.yield_pct))}</td>
      <td>${statusBadge}</td>
      <td>${Number(stock).toFixed(3)}</td>
      <td>${escapeHtml(String(it.estimated_monthly_usage || 0))}</td>
      <td>
        <div class="menu">
          <button class="btn btn-sm btn-secondary" data-menu="${it.id}" aria-haspopup="true" aria-expanded="false" aria-controls="menu-${it.id}" aria-label="خيارات ${escapeHtml(it.name)}">⋯</button>
          <div class="menu-panel hidden" id="menu-${it.id}" role="menu">
            <button type="button" role="menuitem" data-edit="${it.id}">تعديل</button>
            <button type="button" role="menuitem" data-delete="${it.id}">حذف</button>
            ${it.status !== "archived" ? `<button type="button" role="menuitem" data-archive="${it.id}">أرشفة</button>` : ""}
          </div>
        </div>
      </td>
    </tr>`;
  }).join("");

  $("materialsBody").querySelectorAll("[data-menu]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-menu");
      const panel = $("menu-" + id);
      const willOpen = panel.classList.contains("hidden");
      closeActionMenus();
      if (willOpen) {
        panel.classList.remove("hidden");
        btn.setAttribute("aria-expanded", "true");
        const first = panel.querySelector("button");
        if (first) first.focus();
      }
    });
  });
  $("materialsBody").querySelectorAll("[data-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-edit");
      startEdit(id, items);
      closeActionMenus();
    });
  });
  $("materialsBody").querySelectorAll("[data-archive]").forEach((btn) => {
    btn.addEventListener("click", () => {
      archiveItem(btn.getAttribute("data-archive"));
      closeActionMenus();
    });
  });
  $("materialsBody").querySelectorAll("[data-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      deleteItem(btn.getAttribute("data-delete"));
      closeActionMenus();
    });
  });
}

function closeActionMenus() {
  document.querySelectorAll(".menu-panel").forEach((p) => p.classList.add("hidden"));
  document.querySelectorAll("[data-menu]").forEach((b) => b.setAttribute("aria-expanded", "false"));
}

function formField(form, name) {
  return form.elements.namedItem(name);
}

function setUnitFieldsLocked(locked) {
  const form = $("materialForm");
  ["unit", "purchase_unit", "conversion_factor"].forEach((name) => {
    formField(form, name).disabled = locked;
  });
}

function startEdit(id, items) {
  const it = items.find((x) => x.id === id);
  if (!it) return;
  const form = $("materialForm");
  const f = (name) => formField(form, name);
  const hasStock = Number(it.current_stock ?? it.quantity ?? 0) > 0;
  setUnitFieldsLocked(hasStock);
  f("id").value = id;
  f("name").value = it.name || "";
  f("sku").value = it.sku || "";
  f("material_type").value = it.material_type || "food";
  renderFormCategories();
  f("category_id").value = it.category_id || "";
  f("unit").value = it.unit || "pcs";
  f("purchase_unit").value = it.purchase_unit || "";
  f("pack_size").value = it.pack_size || "";
  f("unit_cost").value = it.purchase_price ?? it.unit_cost ?? 0;
  f("conversion_factor").value = it.conversion_factor || 1;
  f("yield_pct").value = it.yield_pct || 100;
  f("status").value = it.status || "active";
  f("estimated_monthly_usage").value = it.estimated_monthly_usage || 0;
  f("supplier").value = it.supplier || "";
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
  const pu = formField(form, "purchase_unit").value || formField(form, "unit").value;
  const u = formField(form, "unit").value;
  return isVegetableOil(formField(form, "name").value) && pu === "l" && u === "g";
}

function maybeOilDensity() {
  const form = $("materialForm");
  if (!oilDensityApplies(form)) return;
  const cur = Number(formField(form, "conversion_factor").value);
  if (!cur || cur === 1) {
    formField(form, "conversion_factor").value = 921;
  }
}

function updatePreview() {
  const form = $("materialForm");
  const unit = formField(form, "unit");
  const pu = formField(form, "purchase_unit").value || unit.value;
  const cf = Number(formField(form, "conversion_factor").value) || 1;
  const cost = Number(formField(form, "unit_cost").value) || 0;
  const usagePrice = cf > 0 ? cost / cf : 0;
  let text = `معامل التحويل: ${cf} ${pu} → ${unit.value} | تكلفة الاستخدام: ${usagePrice.toFixed(4)}`;
  if (oilDensityApplies(form)) {
    text += " (تقريبي: كثافة 0.921)";
  }
  if (unit.disabled) {
    text += " — لا يمكن تغيير الوحدة أو معامل التحويل مع وجود رصيد";
  }
  $("preview").textContent = text;
}

$("materialForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const f = (name) => formField(form, name);
  const purchaseUnit = f("purchase_unit").value || f("unit").value;
  if ((purchaseUnit === "can" || purchaseUnit === "carton") && !(Number(f("pack_size").value) > 0)) {
    showMsg("حجم العبوة (pack size) مطلوب ويجب أن يكون أكبر من صفر لوحدة الشراء can/carton", "error");
    return;
  }
  const payload = {
    name: f("name").value.trim(),
    sku: f("sku").value.trim() || null,
    material_type: f("material_type").value,
    category_id: f("category_id").value || null,
    unit: f("unit").value,
    purchase_unit: f("purchase_unit").value || null,
    pack_size: Number(f("pack_size").value) > 0 ? Number(f("pack_size").value) : null,
    unit_cost: Number(f("unit_cost").value) || 0,
    conversion_factor: Number(f("conversion_factor").value) || 1,
    yield_pct: Number(f("yield_pct").value) || 100,
    status: f("status").value,
    estimated_monthly_usage: Number(f("estimated_monthly_usage").value) || 0,
    supplier: f("supplier").value.trim() || null,
  };
  try {
    let r;
    if (f("id").value) {
      r = await AdminUI.api("PATCH", `/api/inventory/${f("id").value}`, payload);
      if (!r.ok) throw new Error(r.error);
      showMsg("تم التحديث", "success");
    } else {
      r = await AdminUI.api("POST", "/api/inventory", payload);
      if (!r.ok) throw new Error(r.error);
      showMsg("تم الإضافة", "success");
    }
    form.reset();
    f("id").value = "";
    setUnitFieldsLocked(false);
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
  formField(form, "id").value = "";
  setUnitFieldsLocked(false);
  renderFormCategories();
  updatePreview();
});

$("planRefresh").addEventListener("click", loadPurchasePlan);
$("planOrder").addEventListener("click", async () => {
  const days = planCoverDays();
  if (!days) {
    showMsg(t("inv_sug_cover_days_invalid"), "error");
    return;
  }
  const res = await AdminUI.api("POST", "/api/inventory/suggestions/order", { cover_days: days });
  if (!res.ok) {
    showMsg(res.error || "فشل", "error");
    return;
  }
  const created = ((res.data && res.data.created) || []).length;
  showMsg(t("inv_sug_created", { count: created }), "success");
  await loadPurchasePlan();
});
$("applyFilters").addEventListener("click", loadMaterials);
$("fSearch").addEventListener("input", () => { filterBadgeCount(); });
$("filtersToggle").addEventListener("click", () => {
  const p = $("filtersPanel");
  p.open = !p.open;
  $("filtersToggle").setAttribute("aria-expanded", String(p.open));
});

$("filtersPanel").addEventListener("toggle", () => {
  $("filtersToggle").setAttribute("aria-expanded", String($("filtersPanel").open));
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

function applySort(th) {
  const f = th.getAttribute("data-sort");
  if (sortField === f) sortDir = sortDir === "asc" ? "desc" : "asc";
  else { sortField = f; sortDir = "asc"; }
  document.querySelectorAll("th[data-sort]").forEach((node) => {
    let state = "none";
    if (node === th) state = sortDir === "asc" ? "ascending" : "descending";
    node.setAttribute("aria-sort", state);
    const arrow = node.querySelector(".sort-arrow");
    if (arrow) arrow.textContent = node === th ? (sortDir === "asc" ? "▲" : "▼") : "";
  });
  loadMaterials();
}

document.querySelectorAll("th[data-sort]").forEach((th) => {
  th.addEventListener("click", () => applySort(th));
  th.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      applySort(th);
    }
  });
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const openPanel = document.querySelector(".menu-panel:not(.hidden)");
  if (!openPanel) return;
  const btn = document.querySelector(`[data-menu="${openPanel.id.replace(/^menu-/, "")}"]`);
  closeActionMenus();
  if (btn) btn.focus();
});

document.addEventListener("click", (e) => {
  if (!e.target.closest(".menu")) closeActionMenus();
});

function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (!lines.length) return [];
  const header = lines[0].split(",").map((h) => h.trim().replace(/^"|"$/g, ""));
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    const obj = {};
    header.forEach((h, idx) => { obj[h] = cols[idx] != null ? cols[idx] : ""; });
    rows.push(obj);
  }
  return rows;
}

function toNumber(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

async function commitImport(rows) {
  let okCount = 0, failCount = 0;
  for (const r of rows) {
    const payload = {
      name: (r.name || r.Name || "").trim(),
      sku: (r.sku || r.SKU || "").trim() || null,
      material_type: (r.material_type || r.type || "food").trim() || "food",
      unit: (r.unit || "pcs").trim() || "pcs",
      purchase_unit: (r.purchase_unit || "").trim() || null,
      pack_size: toNumber(r.pack_size) > 0 ? toNumber(r.pack_size) : null,
      unit_cost: toNumber(r.unit_cost),
      conversion_factor: toNumber(r.conversion_factor) || 1,
      yield_pct: toNumber(r.yield_pct) || 100,
      status: (r.status || "active").trim() || "active",
      estimated_monthly_usage: toNumber(r.estimated_monthly_usage),
      supplier: (r.supplier || "").trim() || null,
    };
    if (!payload.name) { failCount++; continue; }
    try {
      const res = await AdminUI.api("POST", "/api/inventory", payload);
      if (res.ok) okCount++; else failCount++;
    } catch (e) { failCount++; }
  }
  showMsg(`استيراد: ${okCount} نجح، ${failCount} فشل`, failCount ? "error" : "success");
  await loadMaterials();
  await loadKpi();
}

$("btnTemplate").addEventListener("click", () => {
  const header = ["name", "sku", "material_type", "unit", "purchase_unit", "pack_size", "unit_cost", "conversion_factor", "yield_pct", "status", "estimated_monthly_usage", "supplier"];
  const sample = ["مثال خامة", "SKU1", "food", "kg", "kg", "", "10", "1", "100", "active", "5", "مورد"];
  const csv = header.join(",") + "\n" + sample.join(",") + "\n";
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "materials-template.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

$("btnImport").addEventListener("click", () => { $("importFile").click(); });
$("importFile").addEventListener("change", async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const text = await file.text();
  const rows = parseCsv(text);
  if (!rows.length) { showMsg("الملف فارغ", "error"); e.target.value = ""; return; }
  const preview = $("importPreview");
  preview.classList.remove("hidden");
  preview.innerHTML = `<h2>معاينة (${rows.length} صف)</h2>
    <table><thead><tr>${Object.keys(rows[0]).map((k) => `<th>${escapeHtml(k)}</th>`).join("")}</tr></thead>
    <tbody>${rows.slice(0, 10).map((r) => `<tr>${Object.values(r).map((v) => `<td>${escapeHtml(String(v))}</td>`).join("")}</tr>`).join("")}</tbody></table>
    <div style="margin-top:0.5rem;display:flex;gap:0.5rem">
      <button class="btn" id="confirmImport">تأكيد الاستيراد</button>
      <button class="btn btn-secondary" id="cancelImport">إلغاء</button>
    </div>`;
  document.getElementById("confirmImport").addEventListener("click", async () => {
    preview.classList.add("hidden");
    await commitImport(rows);
  });
  document.getElementById("cancelImport").addEventListener("click", () => {
    preview.classList.add("hidden");
  });
  e.target.value = "";
});
$("btnPurchases").addEventListener("click", () => { window.location.href = "/purchases.html"; });
$("btnAdd").addEventListener("click", () => { document.getElementById("materialForm").scrollIntoView({ behavior: "smooth" }); });

document.addEventListener("DOMContentLoaded", async () => {
  await loadCategories();
  await loadKpi();
  await loadMaterials();
  await loadPurchasePlan();
  updatePreview();
});
