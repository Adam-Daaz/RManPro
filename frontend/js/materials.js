"use strict";

const $ = (id) => document.getElementById(id);

let categories = [];
let sortField = "name";
let sortDir = "asc";
let activeKpiFilter = "";
let movementsItemId = null;

async function loadCategories() {
  const res = await AdminUI.api("GET", "/api/inventory/categories");
  categories = (res.data && res.data.categories) || [];
  renderFormCategories();
  renderFilterCategories();
}

function renderFilterCategories() {
  const opts = categories.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("");
  $("fCategory").innerHTML = `<option value="">${escapeHtml(t("all"))}</option>${opts}`;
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
    [t("js_total"), k.total, "total"],
    [t("st_active"), k.active, "active"],
    [t("mp_below_min"), k.low_stock, "low"],
    [t("mp_zero_balance"), k.zero_stock, "zero"],
    [t("js_stock_value"), AdminUI.formatMoney(k.total_value), "value"],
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
    showMsg(res.error || t("js_fail"), "error");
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
  if (res.data && res.data.facets) applyFacets(res.data.facets);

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
    const statusBadge = t(it.status === "archived" ? "st_archived" : it.status === "suspended" ? "st_suspended" : "st_active");
    const stock = (it.total_stock != null ? it.total_stock : 0);
    const rowClass = it.status !== "active" ? "dimmed" : "";
    const dot = stock <= 0 ? `<span class="dot dot-red" title="${escapeHtml(t("mp_zero_balance"))}" aria-label="${escapeHtml(t("mp_zero_balance"))}"></span>` : (it.min_quantity > 0 && stock <= it.min_quantity ? `<span class="dot dot-amber" title="${escapeHtml(t("mp_below_min"))}" aria-label="${escapeHtml(t("mp_below_min"))}"></span>` : "");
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
          <button class="btn btn-sm btn-secondary" data-menu="${it.id}" aria-haspopup="true" aria-expanded="false" aria-controls="menu-${it.id}" aria-label="${escapeHtml(t("js_options_aria", { name: it.name }))}">⋯</button>
          <div class="menu-panel hidden" id="menu-${it.id}" role="menu">
            <button type="button" role="menuitem" data-edit="${it.id}">${escapeHtml(t("js_edit"))}</button>
            <button type="button" role="menuitem" data-movements="${it.id}">${escapeHtml(t("js_movements_short"))}</button>
            <a role="menuitem" href="/recipes.html?ingredient_id=${it.id}">${escapeHtml(t("js_recipes"))}</a>
            <button type="button" role="menuitem" data-delete="${it.id}">${escapeHtml(t("js_delete"))}</button>
            ${it.status !== "archived" ? `<button type="button" role="menuitem" data-archive="${it.id}">${escapeHtml(t("js_archive"))}</button>` : ""}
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
  $("materialsBody").querySelectorAll("[data-movements]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-movements");
      const it = items.find((x) => x.id === id);
      openMovements(id, it ? it.name : "");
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

function setSelectOptions(select, options) {
  if (!select) return;
  const current = select.value;
  select.innerHTML = options
    .map(([value, label]) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`)
    .join("");
  select.value = current;
}

function applyFacets(facets) {
  if (!facets) return;
  const types = facets.type || {};
  const s = facets.status || {};
  setSelectOptions($("fType"), [
    ["", t("all")],
    ["food", `${t("mp_type_food")} (${types.food || 0})`],
    ["packaging", `${t("mp_type_packaging")} (${types.packaging || 0})`],
  ]);
  setSelectOptions($("fStatus"), [
    ["", `${t("mp_active_f")} (${s.active || 0})`],
    ["all", `${t("all")} (${(s.active || 0) + (s.archived || 0) + (s.suspended || 0)})`],
    ["active", `${t("st_active")} (${s.active || 0})`],
    ["archived", `${t("st_archived")} (${s.archived || 0})`],
    ["suspended", `${t("st_suspended")} (${s.suspended || 0})`],
  ]);
  const cats = facets.categories || {};
  const catCurrent = $("fCategory").value;
  const catOpts = categories
    .map((c) => `<option value="${c.id}">${escapeHtml(c.name)} (${cats[c.id] || 0})</option>`)
    .join("");
  $("fCategory").innerHTML = `<option value="">${escapeHtml(t("all"))}</option>${catOpts}`;
  $("fCategory").value = catCurrent;
}

function openMaterialModal() {
  $("materialModal").classList.remove("hidden");
  const first = $("materialForm").elements.namedItem("name");
  if (first) first.focus();
}

function closeMaterialModal() {
  $("materialModal").classList.add("hidden");
}

function openMovements(id, name) {
  movementsItemId = id;
  $("movementsTitle").textContent = t("js_movements_title", { name });
  $("mvType").value = "";
  $("mvFrom").value = "";
  $("mvTo").value = "";
  $("movementsModal").classList.remove("hidden");
  loadMovements();
}

function closeMovementsModal() {
  $("movementsModal").classList.add("hidden");
  movementsItemId = null;
}

async function loadMovements() {
  if (!movementsItemId) return;
  const params = new URLSearchParams();
  params.set("limit", "100");
  if ($("mvType").value) params.set("type", $("mvType").value);
  if ($("mvFrom").value) params.set("from", $("mvFrom").value);
  if ($("mvTo").value) params.set("to", $("mvTo").value);
  const res = await AdminUI.api(
    "GET",
    `/api/inventory/materials/${movementsItemId}/movements?${params.toString()}`
  );
  if (!res.ok) {
    showMsg(res.error || t("js_fail"), "error");
    return;
  }
  const txs = (res.data && res.data.transactions) || [];
  const TYPE_KEYS = {
    purchase: "inv_type_purchase",
    usage: "inv_type_usage",
    waste: "inv_type_waste",
    adjustment: "inv_type_adjustment",
    refund_in: "orders_refund",
    count: "inv_type_count",
    transfer: "inv_type_transfer",
    opening: "inv_type_opening",
  };
  const typeLabel = (type) => (TYPE_KEYS[type] ? t(TYPE_KEYS[type]) : type || "");
  const fmtDate = (v) =>
    window.RManUI && typeof window.RManUI.formatDateTime === "function"
      ? window.RManUI.formatDateTime(v)
      : String(v || "");
  $("movementsBody").innerHTML = txs.length
    ? txs
        .map(
          (t) => `<tr>
        <td>${escapeHtml(fmtDate(t.created_at))}</td>
        <td>${escapeHtml(typeLabel(t.type))}</td>
        <td>${escapeHtml(String(t.qty_change))}</td>
        <td>${escapeHtml(String(t.qty_after))}</td>
        <td>${escapeHtml(t.branch_name || "—")}</td>
        <td>${escapeHtml(t.note || "—")}</td>
      </tr>`
        )
        .join("")
    : `<tr><td colspan="6" class="empty">${escapeHtml(t("js_no_movements"))}</td></tr>`;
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
  openMaterialModal();
  showMsg(t("js_edit_msg", { name: it.name }), "success");
}

async function archiveItem(id) {
  if (!confirm(t("js_confirm_archive_material"))) return;
  try {
    const r = await AdminUI.api("PATCH", `/api/inventory/${id}`, { status: "archived" });
    if (!r.ok) throw new Error(r.error);
    showMsg(t("js_archived_ok"), "success");
    await loadMaterials();
    await loadKpi();
  } catch (e) {
    showMsg(e.message || t("js_fail"), "error");
  }
}

async function deleteItem(id) {
  if (!confirm(t("js_confirm_delete_material"))) return;
  try {
    const r = await AdminUI.api("DELETE", `/api/inventory/${id}`);
    if (!r.ok) throw new Error(r.error);
    showMsg(t("js_deleted_ok"), "success");
    await loadMaterials();
    await loadKpi();
  } catch (e) {
    showMsg(e.message || t("js_fail"), "error");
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
  let text = t("js_preview_density", {
    cf,
    from: pu,
    to: unit.value,
    price: usagePrice.toFixed(4),
  });
  if (oilDensityApplies(form)) {
    text += t("js_oil_approx");
  }
  if (unit.disabled) {
    text += t("js_unit_locked");
  }
  $("preview").textContent = text;
}

$("materialForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const f = (name) => formField(form, name);
  const purchaseUnit = f("purchase_unit").value || f("unit").value;
  if ((purchaseUnit === "can" || purchaseUnit === "carton") && !(Number(f("pack_size").value) > 0)) {
    showMsg(t("js_pack_size_required"), "error");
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
  const submitBtn = form.querySelector('button[type="submit"]');
  AdminUI.setBusy(submitBtn, true);
  AdminUI.saveStatus("msg", "saving");
  try {
    let r;
    if (f("id").value) {
      r = await AdminUI.api("PATCH", `/api/inventory/${f("id").value}`, payload);
      if (!r.ok) throw new Error(r.error);
      AdminUI.saveStatus("msg", "saved", t("js_updated_ok"));
    } else {
      r = await AdminUI.api("POST", "/api/inventory", payload);
      if (!r.ok) throw new Error(r.error);
      AdminUI.saveStatus("msg", "saved", t("js_added_ok"));
    }
    form.reset();
    f("id").value = "";
    setUnitFieldsLocked(false);
    renderFormCategories();
    updatePreview();
    closeMaterialModal();
    await loadMaterials();
    await loadKpi();
  } catch (err) {
    AdminUI.saveStatus("msg", "error", err.message || t("js_fail"));
  } finally {
    AdminUI.setBusy(submitBtn, false);
  }
});

$("resetForm").addEventListener("click", () => {
  const form = $("materialForm");
  form.reset();
  formField(form, "id").value = "";
  setUnitFieldsLocked(false);
  renderFormCategories();
  updatePreview();
  closeMaterialModal();
});
$("closeMaterialModal").addEventListener("click", closeMaterialModal);
$("materialModal").addEventListener("click", (e) => {
  if (e.target === $("materialModal")) closeMaterialModal();
});
$("closeMovements").addEventListener("click", closeMovementsModal);
$("movementsModal").addEventListener("click", (e) => {
  if (e.target === $("movementsModal")) closeMovementsModal();
});
$("mvRefresh").addEventListener("click", loadMovements);

$("planRefresh").addEventListener("click", loadPurchasePlan);
$("planOrder").addEventListener("click", async () => {
  const days = planCoverDays();
  if (!days) {
    showMsg(t("inv_sug_cover_days_invalid"), "error");
    return;
  }
  const res = await AdminUI.api("POST", "/api/inventory/suggestions/order", { cover_days: days });
  if (!res.ok) {
    showMsg(res.error || t("js_fail"), "error");
    return;
  }
  const created = ((res.data && res.data.created) || []).length;
  showMsg(t("inv_sug_created", { count: created }), "success");
  await loadPurchasePlan();
});
$("applyFilters").addEventListener("click", loadMaterials);
$("fSearch").addEventListener("input", () => { filterBadgeCount(); });
["fType", "fStatus", "fCategory", "fAlert"].forEach((id) => {
  $(id).addEventListener("change", () => {
    filterBadgeCount();
    loadMaterials();
  });
});
$("fSort").addEventListener("change", () => {
  sortField = $("fSort").value;
  loadMaterials();
});
$("fOrder").addEventListener("change", () => {
  sortDir = $("fOrder").value;
  loadMaterials();
});
$("mvType").addEventListener("change", loadMovements);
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
  if (!$("movementsModal").classList.contains("hidden")) {
    closeMovementsModal();
    return;
  }
  if (!$("materialModal").classList.contains("hidden")) {
    closeMaterialModal();
    return;
  }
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


$("btnTemplate").addEventListener("click", () => {
  const header = ["name", "sku", "material_type", "unit", "purchase_unit", "pack_size", "unit_cost", "conversion_factor", "yield_pct", "status", "estimated_monthly_usage", "supplier"];
  const sample = [t("js_sample_material"), "SKU1", "food", "kg", "kg", "", "10", "1", "100", "active", "5", t("js_sample_supplier")];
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
  if (!rows.length) { showMsg(t("js_file_empty"), "error"); e.target.value = ""; return; }
  const previewRes = await AdminUI.api("POST", "/api/inventory/materials/import", { rows, commit: false });
  if (!previewRes.ok) {
    showMsg(previewRes.error || t("js_fail"), "error");
    e.target.value = "";
    return;
  }
  const previewData = previewRes.data || {};
  const previewRows = previewData.preview || rows;
  const preview = $("importPreview");
  preview.classList.remove("hidden");
  const previewTitle = t("js_preview_title", {
    total: previewData.total ?? rows.length,
    valid: previewData.valid_count ?? 0,
    invalid: previewData.invalid_count ?? 0,
  });
  preview.innerHTML = `<h2>${escapeHtml(previewTitle)}</h2>
    <table><thead><tr><th>#</th><th>${escapeHtml(t("name"))}</th><th>${escapeHtml(t("status"))}</th><th>${escapeHtml(t("js_errors"))}</th></tr></thead>
    <tbody>${previewRows.map((r) => `<tr>
      <td>${escapeHtml(String(r.index != null ? r.index + 1 : ""))}</td>
      <td>${escapeHtml(String(r.name || ""))}</td>
      <td>${escapeHtml(r.valid ? t("js_valid") : t("js_invalid"))}</td>
      <td>${escapeHtml((r.errors || []).join("; "))}</td>
    </tr>`).join("")}</tbody></table>
    <div style="margin-top:0.5rem;display:flex;gap:0.5rem">
      <button class="btn" id="confirmImport" ${previewData.valid_count === 0 ? "disabled" : ""}>${escapeHtml(t("js_confirm_import"))}</button>
      <button class="btn btn-secondary" id="cancelImport">${escapeHtml(t("cancel"))}</button>
    </div>`;
  document.getElementById("confirmImport").addEventListener("click", async () => {
    preview.classList.add("hidden");
    const commitRes = await AdminUI.api("POST", "/api/inventory/materials/import", { rows, commit: true });
    if (!commitRes.ok) {
      showMsg(commitRes.error || t("js_fail"), "error");
      return;
    }
    const d = commitRes.data || {};
    showMsg(t("js_import_done", { created: d.created || 0, failed: d.failed || 0 }), d.failed ? "error" : "success");
    await loadMaterials();
    await loadKpi();
  });
  document.getElementById("cancelImport").addEventListener("click", () => {
    preview.classList.add("hidden");
  });
  e.target.value = "";
});
$("btnAdd").addEventListener("click", () => {
  const form = $("materialForm");
  form.reset();
  formField(form, "id").value = "";
  setUnitFieldsLocked(false);
  renderFormCategories();
  updatePreview();
  openMaterialModal();
});

document.addEventListener("DOMContentLoaded", async () => {
  await loadCategories();
  await loadKpi();
  await loadMaterials();
  await loadPurchasePlan();
  updatePreview();
});
