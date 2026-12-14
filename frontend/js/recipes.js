"use strict";

const UI = window.AdminUI;

let items = [];
let inventory = [];
let usage = [];

function flatItems() {
  return items.flatMap((category) =>
    (category.items || []).map((item) => ({ ...item, category_name: category.name }))
  );
}

function fillSelects() {
  UI.fillSelect(
    document.getElementById("recipeItem"),
    flatItems().map((item) => ({ value: item.id, label: item.name }))
  );
  UI.fillSelect(
    document.getElementById("recipeSubItem"),
    [{ value: "", label: "—" }].concat(
      flatItems().map((item) => ({ value: item.id, label: item.name }))
    )
  );
  UI.fillSelect(
    document.getElementById("recipeIngredient"),
    [{ value: "", label: "—" }].concat(
      inventory.map((item) => ({ value: item.id, label: `${item.name} (${item.unit})` }))
    )
  );
}

function selectedItem() {
  const select = document.getElementById("recipeItem");
  return flatItems().find((item) => item.id === select.value) || null;
}

// Cost of one usage unit: the price of one purchase unit, divided by the
// conversion factor and by the yield (same rule as v_menu_item_cost).
function effectiveUnitCost(unitCost, conversionFactor, yieldPct) {
  const price = Number(unitCost) || 0;
  const factor = Number(conversionFactor) || 1;
  const yieldRate = (Number(yieldPct) || 100) / 100;
  return price / factor / yieldRate;
}

function unitCostFor(row) {
  if (row.unit_cost != null && row.unit_cost !== "") {
    return effectiveUnitCost(row.unit_cost, row.conversion_factor, row.yield_pct);
  }
  const inv = inventory.find((i) => i.id === row.inventory_item_id);
  return inv && inv.unit_cost != null
    ? effectiveUnitCost(inv.unit_cost, inv.conversion_factor, inv.yield_pct)
    : 0;
}

function renderUsage() {
  const body = document.getElementById("usageBody");
  if (!body) return;
  const item = selectedItem();
  const rows = item ? usage.filter((row) => row.menu_item_id === item.id) : [];

  let missingCost = false;
  body.innerHTML = rows.length
    ? rows
        .map((row) => {
          const isSub = Boolean(row.sub_menu_item_id);
          const sub = isSub ? flatItems().find((i) => i.id === row.sub_menu_item_id) : null;
          const uc = isSub ? Number(sub && sub.computed_cost ? sub.computed_cost : 0) : unitCostFor(row);
          const inv = inventory.find((i) => i.id === row.inventory_item_id);
          const hasCost = isSub
            ? Boolean(sub && Number(sub.computed_cost) > 0)
            : (row.unit_cost != null && row.unit_cost !== "") || (inv && inv.unit_cost != null && inv.unit_cost !== "");
          if (!hasCost) missingCost = true;
          const lineCost = Number(row.qty_per_unit || 0) * uc;
          const name = isSub ? `${t("recipes_sub_row")}: ${row.sub_menu_item_name || ""}` : row.inventory_item_name;
          const unitLabel = isSub ? t("recipes_portion") : row.unit;
          return `<tr>
            <td data-label="${escapeHtml(t("recipes_ingredient"))}">${escapeHtml(name)}</td>
            <td data-label="${escapeHtml(t("recipes_qty"))}">${UI.money(row.qty_per_unit)}</td>
            <td data-label="${escapeHtml(t("inv_unit"))}">${escapeHtml(unitLabel)}</td>
            <td data-label="${escapeHtml(t("recipes_unit_cost"))}">${uc ? UI.money(uc) : "—"}</td>
            <td data-label="${escapeHtml(t("recipes_line_cost"))}">${uc ? UI.money(lineCost) : "—"}</td>
            <td><button class="btn btn-sm btn-danger" data-delete-usage="${escapeHtml(row.id)}">${escapeHtml(t("delete"))}</button></td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="6" class="empty">${escapeHtml(t("recipes_empty"))}</td></tr>`;

  const cost = item ? Number(item.computed_cost || 0) : 0;
  UI.text("recipeCost", UI.money(cost));
  UI.text("recipeFoodCost", item ? UI.money(item.food_cost) : "—");
  UI.text("recipePackCost", item ? UI.money(item.pack_cost) : "—");
  UI.text(
    "recipeExtras",
    item ? UI.money(Number(item.extra_labor || 0) + Number(item.extra_overhead || 0)) : "—"
  );
  const wasteEl = document.querySelector("#recipeMetaForm [name=waste_rate_pct]");
  if (wasteEl) wasteEl.value = item ? Number(item.waste_rate_pct || 0) : "";
  const price = item ? Number(item.price || 0) : 0;
  UI.text("recipePrice", price ? UI.money(price) : "—");
  const profit = price - cost;
  // A negative number in an RTL page moves the minus sign to the wrong end.
  // Isolate the value left-to-right so "-7.60" and "-253.3%" read correctly.
  const ltr = (text) => "\u2066" + text + "\u2069";
  UI.text("recipeProfit", (price || cost) ? ltr(UI.money(profit)) : "—");
  const margin = price > 0 ? (profit / price) * 100 : 0;
  UI.text("recipeMargin", price > 0 ? ltr(margin.toFixed(1) + "%") : "—");

  const warn = document.getElementById("recipeCostWarn");
  if (warn) {
    if (missingCost && rows.length) {
      warn.textContent = t("recipes_missing_cost");
      warn.style.display = "block";
    } else {
      warn.style.display = "none";
    }
  }
}

async function loadAll() {
  const [menuResult, inventoryResult, usageResult] = await Promise.all([
    UI.api("GET", "/api/menu"),
    UI.api("GET", "/api/inventory"),
    UI.api("GET", "/api/inventory/usage"),
  ]);
  items = (menuResult.ok && menuResult.data.categories) || [];
  inventory = (inventoryResult.ok && inventoryResult.data.items) || [];
  usage = (usageResult.ok && usageResult.data.usage) || [];

  const current = document.getElementById("recipeItem").value;
  fillSelects();
  if (current) document.getElementById("recipeItem").value = current;
  renderUsage();
}

document.getElementById("recipeItem").addEventListener("change", renderUsage);

document.getElementById("usageForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const subId = data.sub_menu_item_id || "";
  const invId = data.inventory_item_id || "";
  if (!data.menu_item_id || (!invId && !subId) || (invId && subId)) {
    return UI.showMsg("msg", t("recipes_choose"), true);
  }
  const qty = Number(data.qty_per_unit);
  if (!Number.isFinite(qty) || qty <= 0) {
    return UI.showMsg("msg", t("recipes_qty_invalid"), true);
  }
  const payload = { menu_item_id: data.menu_item_id, qty_per_unit: qty };
  if (data.group_type === "pack") payload.group_type = "pack";
  if (subId) payload.sub_menu_item_id = subId;
  else payload.inventory_item_id = invId;
  const result = await UI.api("POST", "/api/inventory/usage", payload);
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("recipes_saved"));
  event.target.reset();
  // Keep the dish the user just edited; reset() would jump to the first item.
  document.getElementById("recipeItem").value = data.menu_item_id;
  loadAll();
});

document.getElementById("recipeMetaForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const item = selectedItem();
  if (!item) return UI.showMsg("msg", t("recipes_choose"), true);
  const raw = event.target.elements.waste_rate_pct.value;
  const waste = Number(raw);
  if (!Number.isFinite(waste) || waste < 0 || waste > 100) {
    return UI.showMsg("msg", t("recipes_waste_invalid"), true);
  }
  const result = await UI.api("PATCH", `/api/menu/items/${item.id}`, { waste_rate_pct: waste });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("recipes_waste_saved"));
  loadAll();
});

document.getElementById("usageBody").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-delete-usage]");
  if (!button) return;
  if (!confirm(t("recipes_delete_confirm"))) return;
  const result = await UI.api("DELETE", `/api/inventory/usage/${button.dataset.deleteUsage}`);
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("recipes_deleted"));
  loadAll();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && UI.currentUser()) {
    loadAll();
  }
});

// Live refresh across tabs when unit_cost changes in inventory.
try {
  if (typeof BroadcastChannel !== "undefined") {
    const bc = new BroadcastChannel("rman-inventory");
    bc.onmessage = (e) => {
      if (e && e.data && e.data.type === "unit_cost_changed" && UI.currentUser()) {
        loadAll();
      }
    };
  }
} catch (e) {}

// Fallback for browsers without BroadcastChannel: storage event.
window.addEventListener("storage", (e) => {
  if (e.key === "rman-inv-unit-cost" && UI.currentUser()) loadAll();
});

if (!UI.currentUser()) {
  window.location.href = "/login.html";
} else {
  loadAll();
}

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    renderUsage();
    loadAll();
  });
}
