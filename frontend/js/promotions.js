"use strict";

/*
 * Promotions screen for one restaurant.
 *
 * The server already stores every promotion kind; this page is the one place
 * a manager builds them. Each kind shows only the fields it needs, so a
 * buy-one-get-one offer never asks for a time window.
 *
 * Applying is not a button here. A promotion with auto_apply is priced by the
 * POS at checkout (POST /api/orders/:id/promotions/auto-apply).
 */

/* eslint-env browser */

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

function lang() {
  return typeof getLang === "function" ? getLang() : "ar";
}

// What each kind asks for. `target` says which list the applies_to picker
// offers: the item, the category, or nothing (whole order).
const KIND_RULES = {
  manual: { code: true, value: true, scope: true, target: "scope", window: false, bogo: false },
  happy_hour: { code: false, value: true, scope: false, target: null, window: true, bogo: false },
  bogo: { code: false, value: false, scope: false, target: null, window: false, bogo: true },
  combo: { code: false, value: true, scope: false, target: "item", window: false, bogo: false },
  auto: { code: true, value: true, scope: true, target: "scope", window: false, bogo: false },
};

const KIND_KEYS = {
  manual: "kind_manual",
  happy_hour: "kind_happy_hour",
  bogo: "kind_bogo",
  combo: "kind_combo",
  auto: "kind_auto",
};

const DAY_KEYS = ["day_sun", "day_mon", "day_tue", "day_wed", "day_thu", "day_fri", "day_sat"];

let menuItems = [];
let categories = [];
let promotions = [];
let editingId = null;

function el(id) {
  return document.getElementById(id);
}

function notify(text, isError) {
  if (window.RManUI && window.RManUI.toast) {
    window.RManUI.toast(text, isError ? "error" : "success");
  }
}

function show(node, visible) {
  if (node) node.classList.toggle("hidden", !visible);
}

async function parseError(res) {
  try {
    const body = await res.json();
    return (body && body.error && body.error.message) || `HTTP ${res.status}`;
  } catch (err) {
    return `HTTP ${res.status}`;
  }
}

async function api(method, path, body) {
  const options = { method, headers: authHeaders() };
  if (body !== undefined) {
    options.headers = authHeaders({ "Content-Type": "application/json" });
    options.body = JSON.stringify(body);
  }
  const res = await fetch(path, options);
  if (handleUnauthorized(res)) return null;
  if (!res.ok) {
    notify(await parseError(res), true);
    return null;
  }
  return res.json();
}

// ---- the form follows the promotion kind --------------------------------

function rules() {
  return KIND_RULES[el("promoKind").value] || KIND_RULES.manual;
}

function fillAppliesChoices(kind) {
  const select = el("promoAppliesTo");
  if (!select) return;
  const rule = KIND_RULES[kind] || KIND_RULES.manual;
  const byCategory = rule.target === "scope" && el("promoScope").value === "category";
  const source = byCategory
    ? categories.map((c) => ({ id: c.id, name: c.name, nameEn: c.name_en }))
    : menuItems.map((i) => ({ id: i.id, name: i.name, nameEn: i.name_en }));
  const keep = select.value;

  el("appliesLabel").textContent = t(byCategory ? "promotion_applies_category" : "promotion_applies_item");
  select.innerHTML =
    `<option value="">${escapeHtml(t("promotion_pick"))}</option>` +
    source
      .map(
        (item) =>
          `<option value="${escapeHtml(item.id)}">${escapeHtml(
            lang() === "en" && item.nameEn ? item.nameEn : item.name
          )}</option>`
      )
      .join("");
  select.value = source.some((item) => item.id === keep) ? keep : "";
}

function syncKind() {
  const kind = el("promoKind").value;
  const rule = rules();

  show(el("windowRow"), rule.window);
  show(el("bogoRow"), rule.bogo);
  show(el("codeField"), rule.code);
  show(el("typeField"), rule.value);
  show(el("valueField"), rule.value);
  show(el("scopeField"), rule.scope);
  show(el("appliesField"), Boolean(rule.target) && (rule.target === "item" || el("promoScope").value !== "order"));

  // Every automatic kind is on; a manual code is chosen by the cashier.
  const auto = el("promoAutoApply");
  auto.disabled = kind === "manual";
  auto.checked = kind !== "manual";

  if (rule.target) fillAppliesChoices(kind);
}

function selectedDays() {
  return Array.from(document.querySelectorAll("#promoDays input:checked")).map((input) =>
    Number(input.value)
  );
}

function readForm() {
  const kind = el("promoKind").value;
  const rule = rules();
  const body = {
    name: el("promoName").value.trim(),
    promotion_kind: kind,
    type: rule.value ? el("promoType").value : "fixed",
    value: rule.value ? Number(el("promoValue").value) || 0 : 0,
    // Only a manual or generic promotion can be limited to an item or a
    // category; the other kinds are one offer on the order.
    scope: rule.scope ? el("promoScope").value : "order",
    auto_apply: el("promoAutoApply").checked,
    is_active: el("promoActive").checked,
  };

  const code = rule.code ? el("promoCode").value.trim() : "";
  if (code) body.code = code;

  const appliesTo = el("promoAppliesTo").value;
  if (appliesTo && (rule.target === "item" || body.scope !== "order")) body.applies_to = appliesTo;

  for (const [key, field] of [
    ["min_order_total", "promoMinTotal"],
    ["max_discount", "promoMaxDiscount"],
    ["usage_limit", "promoUsageLimit"],
  ]) {
    if (el(field).value !== "") body[key] = Number(el(field).value);
  }

  if (rule.window) {
    body.days_of_week = selectedDays();
    body.start_time = el("promoStartTime").value || undefined;
    body.end_time = el("promoEndTime").value || undefined;
  }
  if (rule.bogo) {
    body.buy_qty = Number(el("promoBuyQty").value) || undefined;
    body.get_qty = Number(el("promoGetQty").value) || undefined;
  }
  return body;
}

function resetForm() {
  editingId = null;
  el("promoForm").reset();
  el("promoValue").value = "0";
  el("promoActive").checked = true;
  el("formHeading").textContent = t("promotions_new");
  syncKind();
}

function fillForm(promo) {
  editingId = promo.id;
  el("promoKind").value = promo.promotion_kind || "manual";
  el("promoName").value = promo.name || "";
  el("promoCode").value = promo.code || "";
  el("promoType").value = promo.type === "fixed" ? "fixed" : "percent";
  el("promoValue").value = promo.value ?? 0;
  el("promoScope").value = promo.scope || "order";
  el("promoAutoApply").checked = Boolean(promo.auto_apply);
  el("promoActive").checked = Boolean(promo.is_active);
  el("promoMinTotal").value = promo.min_order_total ?? "";
  el("promoMaxDiscount").value = promo.max_discount ?? "";
  el("promoUsageLimit").value = promo.usage_limit ?? "";
  el("promoBuyQty").value = promo.buy_qty ?? "";
  el("promoGetQty").value = promo.get_qty ?? "";
  el("promoStartTime").value = promo.start_time ? String(promo.start_time).slice(0, 5) : "";
  el("promoEndTime").value = promo.end_time ? String(promo.end_time).slice(0, 5) : "";
  const days = Array.isArray(promo.days_of_week) ? promo.days_of_week.map(Number) : [];
  document.querySelectorAll("#promoDays input").forEach((input) => {
    input.checked = days.includes(Number(input.value));
  });
  el("formHeading").textContent = t("promotions_edit");
  syncKind();
  if (promo.applies_to) {
    const select = el("promoAppliesTo");
    if (Array.from(select.options).some((option) => option.value === promo.applies_to)) {
      select.value = promo.applies_to;
    }
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// ---- list ---------------------------------------------------------------

function promotionValue(promo) {
  const value = Number(promo.value || 0);
  if (promo.promotion_kind === "bogo") {
    return t("promotion_bogo_rule", { buy: promo.buy_qty || 1, get: promo.get_qty || 1 });
  }
  return promo.type === "percent" ? `${value}%` : value.toFixed(2);
}

function promotionWindow(promo) {
  const parts = [];
  if (promo.promotion_kind === "happy_hour") {
    const days = Array.isArray(promo.days_of_week) ? promo.days_of_week.map(Number) : [];
    if (days.length) parts.push(days.map((day) => t(DAY_KEYS[day])).join(" · "));
    if (promo.start_time && promo.end_time) {
      parts.push(`${String(promo.start_time).slice(0, 5)}–${String(promo.end_time).slice(0, 5)}`);
    }
  }
  if (promo.ends_at) parts.push(`${t("promotion_until")} ${String(promo.ends_at).slice(0, 10)}`);
  if (promo.usage_limit) {
    parts.push(t("promotion_used_of", { used: promo.used_count || 0, limit: promo.usage_limit }));
  }
  return parts.join(" · ");
}

function statusBadge(promo) {
  if (!promo.is_active) return `<span class="badge badge-off">${escapeHtml(t("promotion_status_off"))}</span>`;
  if (promo.ends_at && new Date(promo.ends_at) < new Date()) {
    return `<span class="badge badge-off">${escapeHtml(t("promotion_status_ended"))}</span>`;
  }
  return `<span class="badge badge-on">${escapeHtml(t("promotion_status_active"))}</span>`;
}

function renderList() {
  const box = el("promoList");
  if (!box) return;
  if (promotions.length === 0) {
    box.innerHTML = `<div class="empty">${escapeHtml(t("promotions_empty"))}</div>`;
    return;
  }
  box.innerHTML = promotions
    .map((promo) => {
      const meta = promotionWindow(promo);
      return `<div class="promo" data-id="${escapeHtml(promo.id)}">
        <div class="promo-head">
          <span class="promo-name">${escapeHtml(promo.name)}</span>
          <span class="badge">${escapeHtml(t(KIND_KEYS[promo.promotion_kind] || "kind_manual"))}</span>
          <span class="badge">${escapeHtml(promotionValue(promo))}</span>
          ${statusBadge(promo)}
          ${promo.auto_apply ? `<span class="badge">${escapeHtml(t("promotion_auto_tag"))}</span>` : ""}
          ${promo.code ? `<span class="badge" dir="ltr">${escapeHtml(promo.code)}</span>` : ""}
        </div>
        ${meta ? `<div class="promo-meta">${escapeHtml(meta)}</div>` : ""}
        <div class="promo-actions">
          <button class="btn btn-sm" type="button" data-action="edit">${escapeHtml(t("promotion_edit"))}</button>
          <button class="btn btn-sm btn-secondary" type="button" data-action="toggle">${escapeHtml(
            promo.is_active ? t("promotion_disable") : t("promotion_enable")
          )}</button>
          <button class="btn btn-sm btn-danger" type="button" data-action="delete">${escapeHtml(t("delete"))}</button>
        </div>
      </div>`;
    })
    .join("");
}

// ---- data ---------------------------------------------------------------

async function loadMenu() {
  const data = await api("GET", "/api/menu");
  if (!data) return;
  const list = Array.isArray(data.categories) ? data.categories : [];
  categories = list.map((c) => ({ id: c.id, name: c.name, name_en: c.name_en }));
  menuItems = list.flatMap((c) =>
    (c.items || []).map((item) => ({ id: item.id, name: item.name, name_en: item.name_en }))
  );
  syncKind();
}

async function loadPromotions() {
  const data = await api("GET", "/api/discounts");
  if (!data) return;
  promotions = Array.isArray(data.discounts) ? data.discounts : [];
  renderList();
}

// ---- wiring -------------------------------------------------------------

document.getElementById("promoKind").addEventListener("change", syncKind);
document.getElementById("promoScope").addEventListener("change", syncKind);
document.getElementById("promoAppliesTo").addEventListener("change", () => {});
document.getElementById("promoType").addEventListener("change", () => {});

document.getElementById("cancelEdit").addEventListener("click", () => {
  resetForm();
  renderList();
});

document.getElementById("promoForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = readForm();
  if (!body.name) {
    notify(t("promotion_name_required"), true);
    return;
  }
  const saved = editingId
    ? await api("PATCH", `/api/discounts/${editingId}`, body)
    : await api("POST", "/api/discounts", body);
  if (!saved) return;
  notify(t("promotion_saved"));
  resetForm();
  await loadPromotions();
});

document.getElementById("promoList").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  const card = button && button.closest("[data-id]");
  if (!button || !card) return;
  const promo = promotions.find((row) => row.id === card.dataset.id);
  if (!promo) return;

  if (button.dataset.action === "edit") {
    fillForm(promo);
    return;
  }
  if (button.dataset.action === "toggle") {
    const updated = await api("PATCH", `/api/discounts/${promo.id}`, { is_active: !promo.is_active });
    if (!updated) return;
    notify(!promo.is_active ? t("promotion_enabled") : t("promotion_disabled"));
    await loadPromotions();
    return;
  }
  if (button.dataset.action === "delete") {
    if (!window.confirm(t("promotion_confirm_delete"))) return;
    const done = await api("DELETE", `/api/discounts/${promo.id}`);
    if (!done) return;
    if (editingId === promo.id) resetForm();
    notify(t("promotion_deleted"));
    await loadPromotions();
  }
});

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    renderList();
    syncKind();
  });
}

if (!currentUser()) {
  window.location.href = "/login.html";
} else {
  syncKind();
  loadMenu().then(loadPromotions);
}
