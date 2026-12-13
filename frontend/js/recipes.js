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
    document.getElementById("recipeIngredient"),
    inventory.map((item) => ({ value: item.id, label: `${item.name} (${item.unit})` }))
  );
}

function selectedItem() {
  const select = document.getElementById("recipeItem");
  return flatItems().find((item) => item.id === select.value) || null;
}

function renderUsage() {
  const body = document.getElementById("usageBody");
  if (!body) return;
  const item = selectedItem();
  const rows = item ? usage.filter((row) => row.menu_item_id === item.id) : [];

  body.innerHTML = rows.length
    ? rows
        .map(
          (row) => `<tr>
            <td data-label="${escapeHtml(t("recipes_ingredient"))}">${escapeHtml(row.inventory_item_name)}</td>
            <td data-label="${escapeHtml(t("recipes_qty"))}">${UI.money(row.qty_per_unit)}</td>
            <td data-label="${escapeHtml(t("inv_unit"))}">${escapeHtml(row.unit)}</td>
            <td><button class="btn btn-sm btn-danger" data-delete-usage="${escapeHtml(row.id)}">${escapeHtml(t("delete"))}</button></td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="4" class="empty">${escapeHtml(t("recipes_empty"))}</td></tr>`;

  const cost = item ? Number(item.computed_cost || 0) : 0;
  UI.text("recipeCost", UI.money(cost));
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
  if (!data.menu_item_id || !data.inventory_item_id) {
    return UI.showMsg("msg", t("recipes_choose"), true);
  }
  const qty = Number(data.qty_per_unit);
  if (!Number.isFinite(qty) || qty <= 0) {
    return UI.showMsg("msg", t("recipes_qty_invalid"), true);
  }
  const result = await UI.api("POST", "/api/inventory/usage", {
    menu_item_id: data.menu_item_id,
    inventory_item_id: data.inventory_item_id,
    qty_per_unit: qty,
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("recipes_saved"));
  event.target.reset();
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
