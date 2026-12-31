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
  const select = document.getElementById("unitSelect");
  if (select) select.innerHTML = unitChoices(select.value, "unit_default_option");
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
                <input class="item-course" type="text" maxlength="40" value="${escapeHtml(item.course || "")}" placeholder="${escapeHtml(t("course"))}" aria-label="${escapeHtml(t("aria_course"))}">
                <input class="item-course-sort" type="number" step="1" value="${Number(item.course_sort || 0)}" aria-label="${escapeHtml(t("course_sort"))}">
                <input class="item-margin" type="number" min="0" max="99.99" step="0.5" value="${item.target_margin_pct == null ? "" : Number(item.target_margin_pct)}" placeholder="${escapeHtml(t("mgn_target"))}" aria-label="${escapeHtml(t("mgn_target"))}" style="width:90px">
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
    const course = row.querySelector(".item-course").value.trim();
    const courseSort = Number(row.querySelector(".item-course-sort").value || 0);
    const marginRaw = row.querySelector(".item-margin").value.trim();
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
        course: course || null,
        course_sort: Number.isFinite(courseSort) ? courseSort : 0,
        target_margin_pct: marginRaw === "" ? null : Number(marginRaw),
      })
    ) {
      showMsg(t("item_updated"));
      loadMarginAlerts();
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
    const categoryField = form.querySelector('[name="category_id"]');
    if (window.RManForms) window.RManForms.showFieldError(categoryField, t("add_category_first"));
    return;
  }
  if (Number.isNaN(price) || price < 0) {
    showMsg(t("enter_valid_price"), true);
    const priceField = form.querySelector('[name="price"]');
    if (window.RManForms) window.RManForms.showFieldError(priceField, t("enter_valid_price"));
    return;
  }
  const courseSort = Number(data.course_sort || 0);
  const marginRaw = String(data.target_margin_pct || "").trim();
  if (
    await api("POST", "/api/menu/items", {
      ...data,
      price,
      course: (data.course || "").trim() || null,
      course_sort: Number.isFinite(courseSort) ? courseSort : 0,
      target_margin_pct: marginRaw === "" ? null : Number(marginRaw),
    })
  ) {
    showMsg(t("item_added"));
    form.reset();
    loadMenu();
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

// ---- margin guardrails (Atlas phase 4) ----

function marginMsgEl() {
  return document.getElementById("marginMsg");
}

function showMarginMsg(text, isError) {
  const el = marginMsgEl();
  if (!el) return;
  el.textContent = text;
  el.className = `alert show ${isError ? "alert-error" : "alert-success"}`;
}

function renderMarginAlerts(alerts) {
  const body = document.getElementById("marginAlertsBody");
  if (!body) return;
  body.innerHTML = alerts.length
    ? alerts
        .map(
          (row) => `<tr>
            <td data-label="${escapeHtml(t("mgn_item"))}">${escapeHtml(row.item_name)}</td>
            <td data-label="${escapeHtml(t("mgn_price"))}">${Number(row.price).toFixed(2)}</td>
            <td data-label="${escapeHtml(t("mgn_cost"))}">${Number(row.cost).toFixed(2)}</td>
            <td data-label="${escapeHtml(t("mgn_margin"))}">${Number(row.margin_pct).toFixed(1)}% / ${Number(row.target_pct).toFixed(1)}%</td>
            <td data-label="${escapeHtml(t("mgn_suggested"))}">${Number(row.suggested_price).toFixed(2)}</td>
            <td><button class="btn btn-sm btn-secondary" type="button" data-resolve-margin="${escapeHtml(row.id)}">${escapeHtml(t("mgn_resolve"))}</button></td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="6" class="empty">${escapeHtml(t("mgn_empty"))}</td></tr>`;
}

async function loadMarginAlerts() {
  const res = await fetch("/api/menu/margin-alerts", { headers: authHeaders() });
  if (handleUnauthorized(res)) return;
  if (!res.ok) return;
  const data = await res.json();
  renderMarginAlerts((data && data.alerts) || []);
}

const marginRunBtn = document.getElementById("marginRunBtn");
if (marginRunBtn) {
  marginRunBtn.addEventListener("click", async () => {
    const res = await fetch("/api/menu/margin-check", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
    });
    if (handleUnauthorized(res)) return;
    if (!res.ok) return showMarginMsg(t("mgn_failed"), true);
    const data = await res.json();
    showMarginMsg(
      t("mgn_checked", {
        checked: data.checked || 0,
        opened: data.opened || 0,
        resolved: data.resolved || 0,
      }),
      false
    );
    loadMarginAlerts();
  });
}

document.getElementById("marginAlertsBody").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-resolve-margin]");
  if (!button) return;
  const res = await fetch(
    `/api/menu/margin-alerts/${encodeURIComponent(button.dataset.resolveMargin)}/resolve`,
    { method: "PATCH", headers: authHeaders() }
  );
  if (handleUnauthorized(res)) return;
  if (!res.ok) return showMarginMsg(t("mgn_failed"), true);
  showMarginMsg(t("mgn_resolved_ok"), false);
  loadMarginAlerts();
});

// Role-based access is enforced once by the page guard in nav.js.
if (!currentUser()) {
  window.location.href = "/login.html";
} else {
  loadUnits().then(() => {
    loadMenu();
    loadMarginAlerts();
  });
}

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    renderMenu();
    renderModifierGroups();
    const unitSelect = document.getElementById("unitSelect");
    if (unitSelect) unitSelect.innerHTML = unitChoices(unitSelect.value, "unit_default_option");
  });
}
