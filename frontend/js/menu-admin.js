"use strict";

// Every /api call needs the bearer token stored by login.js.
function authHeaders(extra = {}) {
  const token = localStorage.getItem("access_token");
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

function handleUnauthorized(res) {
  if (res && res.status === 401) {
    localStorage.removeItem("access_token");
    window.location.href = "/login.html";
    return true;
  }
  return false;
}

function currentUser() {
  const token = localStorage.getItem("access_token");
  if (!token) return null;
  try {
    const base64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    return JSON.parse(atob(padded));
  } catch (err) {
    return null;
  }
}

let menu = [];
let units = [];

function currentLang() {
  return typeof getLang === "function" ? getLang() : "ar";
}

function unitName(unit) {
  return (currentLang() === "en" && unit.name_en) || unit.name;
}

// `blankKey` names the first, valueless option ("from category" for an item,
// "default unit" for a category); without it only real units are offered.
function unitChoices(selected, blankKey) {
  const choices = units.filter((u) => u.is_active !== false).map((u) => ({ value: u.id, label: unitName(u) }));
  if (blankKey) choices.unshift({ value: "", label: t(blankKey) });
  return options(choices, selected || "");
}

async function loadUnits() {
  const res = await fetch("/api/production-units", { headers: authHeaders() });
  if (handleUnauthorized(res)) return;
  units = res.ok ? (await res.json()).units || [] : [];
  renderUnits();
  const select = document.getElementById("unitSelect");
  if (select) select.innerHTML = unitChoices(select.value, "unit_default_option");
}

function renderUnits() {
  const list = document.getElementById("unitsList");
  if (!list) return;
  list.innerHTML = units
    .map(
      (u) => `<div class="unit-row" data-unit-id="${escapeHtml(u.id)}">
        <input class="u-name" type="text" maxlength="80" value="${escapeHtml(u.name)}" placeholder="${escapeHtml(t("unit_name_ph"))}" aria-label="${escapeHtml(t("aria_unit"))}">
        <input class="u-name-en" type="text" maxlength="80" value="${escapeHtml(u.name_en || "")}" placeholder="${escapeHtml(t("name_en"))}" aria-label="${escapeHtml(t("aria_name_en"))}">
        <select class="u-kind" aria-label="${escapeHtml(t("aria_station"))}">${stationChoices(u.station_kind)}</select>
        <input class="u-printer" type="text" maxlength="40" dir="ltr" value="${escapeHtml(u.printer_key || "")}" placeholder="${escapeHtml(t("unit_printer_key"))}" aria-label="${escapeHtml(t("unit_printer_key"))}">
        <label><input class="u-print" type="checkbox"${u.print_enabled ? " checked" : ""}> ${escapeHtml(t("unit_print"))}</label>
        <label><input class="u-kds" type="checkbox"${u.kds_enabled ? " checked" : ""}> ${escapeHtml(t("unit_kds"))}</label>
        <label><input class="u-default" type="checkbox"${u.is_default ? " checked disabled" : ""}> ${escapeHtml(t("unit_default"))}</label>
        <button class="btn btn-sm" data-unit-action="save">${escapeHtml(t("save"))}</button>
        ${u.is_default ? "" : `<button class="btn btn-sm btn-danger" data-unit-action="delete">${escapeHtml(t("delete"))}</button>`}
      </div>`
    )
    .join("");
}

function showMsg(text, isError) {
  const el = document.getElementById("msg");
  el.textContent = text;
  el.className = `alert show ${isError ? "alert-error" : "alert-success"}`;
  clearTimeout(showMsg.timer);
  showMsg.timer = setTimeout(() => {
    el.className = "alert";
  }, 4000);
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: authHeaders(body ? { "Content-Type": "application/json" } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  if (handleUnauthorized(res)) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    showMsg(data.error?.message || t("operation_failed"), true);
    return null;
  }
  return data;
}

const STATIONS = [
  { value: "kitchen", key: "station_kitchen" },
  { value: "bar", key: "station_bar" },
  { value: "cashier", key: "station_cashier" },
];

function stationChoices(selected) {
  return options(
    STATIONS.map((station) => ({ value: station.value, label: t(station.key) })),
    selected
  );
}

function options(choices, selected) {
  return choices
    .map(
      (c) =>
        `<option value="${escapeHtml(c.value)}"${c.value === selected ? " selected" : ""}>${escapeHtml(c.label)}</option>`
    )
    .join("");
}

function categoryChoices(selected) {
  return options(
    menu.map((c) => ({ value: c.id, label: c.name })),
    selected
  );
}

function renderMenu() {
  const container = document.getElementById("menuList");
  if (menu.length === 0) {
    container.innerHTML = `<div class="empty">${escapeHtml(t("no_categories"))}</div>`;
    return;
  }
  container.innerHTML = menu
    .map((category) => {
      const items = category.items || [];
      const rows = items.length
        ? items
            .map(
              (item) => `<div class="item-row">
                <input class="name-input" type="text" maxlength="100" value="${escapeHtml(item.name)}" aria-label="${escapeHtml(t("aria_item_name"))}">
                <input class="name-en-input" type="text" maxlength="100" value="${escapeHtml(item.name_en || "")}" placeholder="${escapeHtml(t("name_en"))}" aria-label="${escapeHtml(t("aria_name_en"))}">
                ${item.is_available ? "" : `<span class="unavailable">${escapeHtml(t("not_available"))}</span>`}
                <select class="category-input" aria-label="${escapeHtml(t("aria_item_category"))}">${categoryChoices(category.id)}</select>
                <select class="item-unit" aria-label="${escapeHtml(t("aria_unit"))}">${unitChoices(item.production_unit_id, "unit_inherit_category")}</select>
                <input class="price-input" type="number" min="0" step="0.01" value="${Number(item.price).toFixed(2)}" aria-label="${escapeHtml(t("aria_item_price"))}">
                <span class="muted" title="${escapeHtml(t("menu_cost_help"))}">${escapeHtml(t("menu_cost"))}: ${Number(item.computed_cost || 0).toFixed(2)}</span>
                <button class="btn btn-sm" data-action="save-item" data-item-id="${escapeHtml(item.id)}">${escapeHtml(t("save"))}</button>
                <button class="btn btn-sm btn-secondary" data-action="toggle-item" data-item-id="${escapeHtml(item.id)}" data-available="${item.is_available}">
                  ${escapeHtml(t(item.is_available ? "stop" : "activate"))}
                </button>
                <button class="btn btn-sm btn-danger" data-action="delete-item" data-item-id="${escapeHtml(item.id)}">${escapeHtml(t("delete"))}</button>
              </div>`
            )
            .join("")
        : `<div class="empty" style="border-top:1px solid var(--border)">${escapeHtml(t("no_items_in_category"))}</div>`;

      return `<div class="category">
        <div class="category-header">
          <input class="cat-name" type="text" maxlength="100" value="${escapeHtml(category.name)}" aria-label="${escapeHtml(t("aria_category_name"))}">
          <input class="cat-name-en" type="text" maxlength="100" value="${escapeHtml(category.name_en || "")}" placeholder="${escapeHtml(t("name_en"))}" aria-label="${escapeHtml(t("aria_name_en"))}">
          <select class="cat-unit" aria-label="${escapeHtml(t("aria_unit"))}">${unitChoices(category.production_unit_id, "unit_default_option")}</select>
          <button class="btn btn-sm" data-action="save-category" data-category-id="${escapeHtml(category.id)}">${escapeHtml(t("save"))}</button>
          <button class="btn btn-sm btn-danger" data-action="delete-category" data-category-id="${escapeHtml(category.id)}">${escapeHtml(t("delete_category_btn"))}</button>
        </div>
        ${rows}
      </div>`;
    })
    .join("");
}

async function loadMenu() {
  const res = await fetch("/api/menu", { headers: authHeaders() });
  if (handleUnauthorized(res)) return;
  if (!res.ok) return;
  const data = await res.json();
  menu = data.categories || [];
  renderMenu();
  document.getElementById("itemCategory").innerHTML = categoryChoices();
  fillLinkSelects();
  loadModifierGroups();
}

document.getElementById("menuList").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const { action, itemId, categoryId, available } = button.dataset;

  if (action === "save-category") {
    const header = button.closest(".category-header");
    const name = header.querySelector(".cat-name").value.trim();
    const nameEn = header.querySelector(".cat-name-en").value.trim();
    const productionUnitId = header.querySelector(".cat-unit").value || null;
    if (!name) {
      showMsg(t("enter_category_name"), true);
      return;
    }
    if (await api("PATCH", `/api/menu/categories/${categoryId}`, { name, name_en: nameEn, production_unit_id: productionUnitId })) {
      showMsg(t("category_updated"));
      loadMenu();
    }
    return;
  }

  if (action === "delete-category") {
    if (!confirm(t("delete_category_confirm"))) return;
    if (await api("DELETE", `/api/menu/categories/${categoryId}`)) {
      showMsg(t("category_deleted"));
      loadMenu();
    }
    return;
  }

  if (action === "delete-item") {
    if (!confirm(t("delete_item_confirm"))) return;
    if (await api("DELETE", `/api/menu/items/${itemId}`)) {
      showMsg(t("item_deleted"));
      loadMenu();
    }
    return;
  }

  if (action === "toggle-item") {
    const next = available !== "true";
    // The dedicated switch, not a general item edit: it is the one the kitchen
    // is allowed to use, and it pushes the change to every till.
    if (await api("PATCH", `/api/menu/items/${itemId}/availability`, { is_available: next })) {
      showMsg(t(next ? "item_activated" : "item_deactivated"));
      loadMenu();
    }
    return;
  }

  if (action === "save-item") {
    const row = button.closest(".item-row");
    const name = row.querySelector(".name-input").value.trim();
    const nameEn = row.querySelector(".name-en-input").value.trim();
    const categoryId = row.querySelector(".category-input").value;
    const price = Number(row.querySelector(".price-input").value);
    const itemUnitId = row.querySelector(".item-unit").value || null;
    if (!name) {
      showMsg(t("enter_item_name"), true);
      return;
    }
    if (Number.isNaN(price) || price < 0) {
      showMsg(t("enter_valid_price"), true);
      return;
    }
    if (
      await api("PATCH", `/api/menu/items/${itemId}`, {
        name,
        name_en: nameEn,
        category_id: categoryId,
        price,
        production_unit_id: itemUnitId,
      })
    ) {
      showMsg(t("item_updated"));
      loadMenu();
    }
  }
});

document.getElementById("categoryForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const data = Object.fromEntries(new FormData(form).entries());
  if (!data.production_unit_id) delete data.production_unit_id;
  if (await api("POST", "/api/menu/categories", data)) {
    showMsg(t("category_added"));
    form.reset();
    loadMenu();
  }
});

document.getElementById("itemForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const data = Object.fromEntries(new FormData(form).entries());
  const price = Number(data.price);
  if (!data.category_id) {
    showMsg(t("add_category_first"), true);
    return;
  }
  if (Number.isNaN(price) || price < 0) {
    showMsg(t("enter_valid_price"), true);
    return;
  }
  if (await api("POST", "/api/menu/items", { ...data, price })) {
    showMsg(t("item_added"));
    form.reset();
    loadMenu();
  }
});

// ---- production units ----

async function loadAutoTickets() {
  const res = await fetch("/api/production-units/settings", { headers: authHeaders() });
  if (!res.ok) return;
  document.getElementById("autoTickets").checked = Boolean((await res.json()).auto_kitchen_tickets);
}

document.getElementById("autoTickets").addEventListener("change", async (event) => {
  const box = event.target;
  const wanted = box.checked;
  if (await api("PATCH", "/api/production-units/settings", { auto_kitchen_tickets: wanted })) {
    showMsg(t("auto_tickets_saved"));
  } else {
    box.checked = !wanted;
  }
});

document.getElementById("unitForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const data = Object.fromEntries(new FormData(form).entries());
  const body = { name: data.name.trim(), station_kind: data.station_kind };
  if (!body.name) return showMsg(t("unit_enter_name"), true);
  if (data.name_en && data.name_en.trim()) body.name_en = data.name_en.trim();
  if (data.printer_key && data.printer_key.trim()) body.printer_key = data.printer_key.trim();
  if (await api("POST", "/api/production-units", body)) {
    showMsg(t("unit_added"));
    form.reset();
    await loadUnits();
    renderMenu();
  }
});

document.getElementById("unitsList").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-unit-action]");
  if (!button) return;
  const row = button.closest(".unit-row");
  const id = row.dataset.unitId;

  if (button.dataset.unitAction === "delete") {
    if (!confirm(t("unit_delete_confirm"))) return;
    const result = await api("DELETE", `/api/production-units/${id}`);
    if (result) {
      showMsg(t(result.deactivated ? "unit_deactivated" : "unit_deleted"));
      await loadUnits();
      loadMenu();
    }
    return;
  }

  const name = row.querySelector(".u-name").value.trim();
  if (!name) return showMsg(t("unit_enter_name"), true);
  const printerKey = row.querySelector(".u-printer").value.trim();
  const body = {
    name,
    name_en: row.querySelector(".u-name-en").value.trim() || null,
    station_kind: row.querySelector(".u-kind").value,
    printer_key: printerKey || null,
    print_enabled: row.querySelector(".u-print").checked,
    kds_enabled: row.querySelector(".u-kds").checked,
  };
  if (await api("PATCH", `/api/production-units/${id}`, body)) {
    showMsg(t("unit_updated"));
    await loadUnits();
    loadMenu();
  }
});

// ---- cancel reasons ----

let cancelReasons = [];

async function loadCancelReasons() {
  const res = await fetch("/api/cancel-reasons?include_inactive=1", { headers: authHeaders() });
  if (handleUnauthorized(res)) return;
  cancelReasons = res.ok ? (await res.json()).reasons || [] : [];
  renderCancelReasons();
}

// One list serves the cancel dialog and the recall dialog; the usage select
// says in which of them the reason appears.
const REASON_USAGES = [
  ["cancel", "cancel_reason_usage_cancel"],
  ["recall", "cancel_reason_usage_recall"],
  ["both", "cancel_reason_usage_both"],
];

function usageOptions(selected) {
  return REASON_USAGES.map(
    ([value, key]) =>
      `<option value="${value}"${value === selected ? " selected" : ""}>${escapeHtml(t(key))}</option>`
  ).join("");
}

function renderCancelReasons() {
  const list = document.getElementById("cancelReasonsList");
  if (!list) return;
  list.innerHTML = cancelReasons
    .map(
      (r) => `<div class="unit-row" data-reason-code="${escapeHtml(r.code)}">
        <code dir="ltr">${escapeHtml(r.code)}</code>
        <input class="r-name" type="text" maxlength="80" value="${escapeHtml(r.name)}" aria-label="${escapeHtml(t("name"))}">
        <input class="r-name-en" type="text" maxlength="80" value="${escapeHtml(r.name_en || "")}" placeholder="${escapeHtml(t("name_en"))}" aria-label="${escapeHtml(t("name_en"))}">
        <select class="r-usage" aria-label="${escapeHtml(t("cancel_reason_usage"))}">${usageOptions(r.usage || "cancel")}</select>
        <label><input class="r-manager" type="checkbox"${r.requires_manager ? " checked" : ""}> ${escapeHtml(t("cancel_reason_manager"))}</label>
        <label><input class="r-active" type="checkbox"${r.is_active ? " checked" : ""}> ${escapeHtml(t("cancel_reason_active"))}</label>
        <button class="btn btn-sm" data-reason-action="save" data-reason-id="${escapeHtml(r.id)}">${escapeHtml(t("save"))}</button>
      </div>`
    )
    .join("");
}

document.getElementById("cancelReasonForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const data = Object.fromEntries(new FormData(form).entries());
  const body = { code: (data.code || "").trim(), name: (data.name || "").trim() };
  if (!body.code || !body.name) return showMsg(t("cancel_reason_add"), true);
  if (data.name_en && data.name_en.trim()) body.name_en = data.name_en.trim();
  body.requires_manager = Boolean(data.requires_manager);
  body.usage = data.usage || "cancel";
  if (await api("POST", "/api/cancel-reasons", body)) {
    showMsg(t("cancel_reason_added"));
    form.reset();
    await loadCancelReasons();
  }
});

document.getElementById("cancelReasonsList").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-reason-action]");
  if (!button) return;
  const row = button.closest(".unit-row");
  const body = {
    name: row.querySelector(".r-name").value.trim(),
    name_en: row.querySelector(".r-name-en").value.trim() || null,
    requires_manager: row.querySelector(".r-manager").checked,
    is_active: row.querySelector(".r-active").checked,
    usage: row.querySelector(".r-usage").value,
  };
  if (!body.name) return showMsg(t("cancel_reason_add"), true);
  if (await api("PATCH", `/api/cancel-reasons/${button.dataset.reasonId}`, body)) {
    showMsg(t("cancel_reason_updated"));
    await loadCancelReasons();
  }
});

// ---- modifier groups & item links ----

let modifierGroups = [];

function flatItems() {
  return menu.flatMap((category) => (category.items || []).map((item) => ({ ...item, category_name: category.name })));
}

function fillLinkSelects() {
  const itemSelect = document.getElementById("linkItem");
  const groupSelect = document.getElementById("linkGroup");
  if (itemSelect) {
    itemSelect.innerHTML = flatItems()
      .map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`)
      .join("");
  }
  if (groupSelect) {
    groupSelect.innerHTML = modifierGroups
      .map((group) => `<option value="${escapeHtml(group.id)}">${escapeHtml(group.name)}</option>`)
      .join("");
  }
}

function renderModifierGroups() {
  const container = document.getElementById("modifierGroups");
  if (!container) return;
  if (modifierGroups.length === 0) {
    container.innerHTML = `<div class="empty">${escapeHtml(t("modifiers_none"))}</div>`;
    return;
  }
  container.innerHTML = modifierGroups
    .map(
      (group) => `<div class="category" data-group="${escapeHtml(group.id)}">
        <div class="category-header">
          <strong class="cat-name">${escapeHtml(group.name)}</strong>
          <span class="badge">${escapeHtml(group.selection_type)}${group.required ? " • " + escapeHtml(t("modifiers_required")) : ""}</span>
          <button class="btn btn-sm btn-danger" data-delete-group="${escapeHtml(group.id)}">${escapeHtml(t("delete"))}</button>
        </div>
        <div class="item-row">
          <input class="mod-option-name" placeholder="${escapeHtml(t("name"))}" maxlength="80">
          <input class="mod-option-price" type="number" step="0.01" min="0" placeholder="0.00" style="width:100px">
          <button class="btn btn-sm" data-add-option="${escapeHtml(group.id)}">${escapeHtml(t("add"))}</button>
        </div>
        ${(group.modifiers || [])
          .map(
            (option) => `<div class="item-row" data-option="${escapeHtml(option.id)}">
              <input class="mod-option-name" maxlength="80" value="${escapeHtml(option.name)}">
              <input class="mod-option-price" type="number" step="0.01" min="0" style="width:100px" value="${Number(option.price_delta || 0).toFixed(2)}">
              <button class="btn btn-sm" data-save-option="${escapeHtml(option.id)}">${escapeHtml(t("save"))}</button>
              <button class="btn btn-sm btn-secondary" data-toggle-option="${escapeHtml(option.id)}" data-available="${option.is_available !== false}">${escapeHtml(t("activate"))}</button>
            </div>`
          )
          .join("")}
      </div>`
    )
    .join("");
}

async function loadModifierGroups() {
  const result = await api("GET", "/api/menu/modifier-groups");
  modifierGroups = (result && result.groups) || [];
  renderModifierGroups();
  fillLinkSelects();
  showItemLinks();
}

async function showItemLinks() {
  const itemSelect = document.getElementById("linkItem");
  const container = document.getElementById("itemLinks");
  if (!itemSelect || !container || !itemSelect.value) {
    if (container) container.innerHTML = "";
    return;
  }
  const result = await api("GET", `/api/menu/items/${itemSelect.value}/modifier-groups`);
  const groups = (result && result.groups) || [];
  container.innerHTML = groups.length
    ? `<span class="muted">${escapeHtml(t("modifiers_linked"))}: </span>` +
      groups
        .map(
          (group) => `<span class="badge" style="margin-inline-end:0.3rem">${escapeHtml(group.name)}
            <button class="btn btn-sm btn-danger" data-unlink="${escapeHtml(group.id)}" style="padding:0 0.3rem">×</button></span>`
        )
        .join("")
    : `<span class="muted">${escapeHtml(t("modifiers_not_linked"))}</span>`;
}

document.getElementById("groupForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const result = await api("POST", "/api/menu/modifier-groups", {
    name: data.name,
    selection_type: data.selection_type || "single",
    required: data.required === "on",
  });
  if (!result) return;
  showMsg(t("modifiers_saved"));
  event.target.reset();
  loadModifierGroups();
});

document.getElementById("modifierGroups").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-delete-group],button[data-add-option],button[data-save-option],button[data-toggle-option]");
  if (!button) return;
  const { deleteGroup, addOption, saveOption, toggleOption, available } = button.dataset;
  const card = button.closest("[data-group]");

  if (deleteGroup) {
    if (!confirm(t("modifiers_delete_confirm"))) return;
    if (await api("DELETE", `/api/menu/modifier-groups/${deleteGroup}`)) {
      showMsg(t("modifiers_deleted"));
      loadModifierGroups();
    }
    return;
  }

  if (addOption) {
    const nameInput = card.querySelector(".mod-option-name");
    const priceInput = card.querySelector(".mod-option-price");
    if (!nameInput.value.trim()) return showMsg(t("enter_item_name"), true);
    if (
      await api("POST", `/api/menu/modifier-groups/${addOption}/modifiers`, {
        name: nameInput.value.trim(),
        price_delta: Number(priceInput.value) || 0,
      })
    ) {
      showMsg(t("modifiers_saved"));
      loadModifierGroups();
    }
    return;
  }

  if (saveOption) {
    const row = button.closest("[data-option]");
    const name = row.querySelector(".mod-option-name").value.trim();
    const price = Number(row.querySelector(".mod-option-price").value);
    if (!name) return showMsg(t("enter_item_name"), true);
    if (await api("PATCH", `/api/menu/modifiers/${saveOption}`, { name, price_delta: price })) {
      showMsg(t("modifiers_saved"));
      loadModifierGroups();
    }
    return;
  }

  if (toggleOption) {
    const next = available !== "true";
    if (await api("PATCH", `/api/menu/modifiers/${toggleOption}`, { is_available: next })) {
      showMsg(t("modifiers_saved"));
      loadModifierGroups();
    }
  }
});

document.getElementById("linkForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  if (!data.item_id || !data.group_id) return;
  const current = await api("GET", `/api/menu/items/${data.item_id}/modifier-groups`);
  const ids = ((current && current.groups) || []).map((group) => group.id);
  if (!ids.includes(data.group_id)) ids.push(data.group_id);
  if (await api("PUT", `/api/menu/items/${data.item_id}/modifier-groups`, { group_ids: ids })) {
    showMsg(t("modifiers_linked_ok"));
    showItemLinks();
  }
});

document.getElementById("itemLinks").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-unlink]");
  if (!button) return;
  const itemSelect = document.getElementById("linkItem");
  const current = await api("GET", `/api/menu/items/${itemSelect.value}/modifier-groups`);
  const ids = ((current && current.groups) || [])
    .map((group) => group.id)
    .filter((id) => id !== button.dataset.unlink);
  if (await api("PUT", `/api/menu/items/${itemSelect.value}/modifier-groups`, { group_ids: ids })) {
    showMsg(t("modifiers_saved"));
    showItemLinks();
  }
});

document.getElementById("linkItem").addEventListener("change", showItemLinks);

// Role-based access is enforced once by the page guard in nav.js.
if (!currentUser()) {
  window.location.href = "/login.html";
} else {
  document.getElementById("unitKindSelect").innerHTML = stationChoices();
  loadUnits().then(loadMenu);
  loadAutoTickets();
  loadCancelReasons();
}

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    renderMenu();
    renderModifierGroups();
    renderUnits();
    const unitSelect = document.getElementById("unitSelect");
    if (unitSelect) unitSelect.innerHTML = unitChoices(unitSelect.value, "unit_default_option");
    const kindSelect = document.getElementById("unitKindSelect");
    if (kindSelect) kindSelect.innerHTML = stationChoices(kindSelect.value);
  });
}
