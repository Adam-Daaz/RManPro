"use strict";

// Operating settings: production units, automatic kitchen tickets and the
// reason list that both the cancel dialog and the recall dialog read. These
// used to sit inside the menu admin page; they are not menu data, so they live
// here and the menu page keeps only the unit choice per category and item.

const OpUI = window.AdminUI;

function currentLang() {
  return typeof getLang === "function" ? getLang() : "ar";
}

function unitName(unit) {
  return (currentLang() === "en" && unit.name_en) || unit.name;
}

// One builder for every select on the page: [value, i18n key] pairs, and the
// current value.
function selectOptions(pairs, selected) {
  return pairs
    .map(
      ([value, key]) =>
        `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(t(key))}</option>`
    )
    .join("");
}

const STATIONS = [
  ["kitchen", "station_kitchen"],
  ["bar", "station_bar"],
  ["cashier", "station_cashier"],
];

function stationChoices(selected) {
  return selectOptions(STATIONS, selected);
}

let units = [];

function renderUnits() {
  const list = document.getElementById("unitsList");
  if (!list) return;
  list.innerHTML = units
    .map(
      (u) => `<div class="unit-row units" data-unit-id="${escapeHtml(u.id)}">
        <input class="u-name" type="text" maxlength="80" value="${escapeHtml(u.name)}" placeholder="${escapeHtml(t("unit_name_ph"))}" aria-label="${escapeHtml(t("aria_unit"))}">
        <input class="u-name-en" type="text" maxlength="80" value="${escapeHtml(u.name_en || "")}" placeholder="${escapeHtml(t("name_en"))}" aria-label="${escapeHtml(t("aria_name_en"))}">
        <select class="u-kind" aria-label="${escapeHtml(t("aria_station"))}">${stationChoices(u.station_kind)}</select>
        <input class="u-printer" type="text" maxlength="40" dir="ltr" value="${escapeHtml(u.printer_key || "")}" placeholder="${escapeHtml(t("unit_printer_key"))}" aria-label="${escapeHtml(t("unit_printer_key"))}">
        <input class="u-warning" type="number" min="1" max="720" step="1" inputmode="numeric" value="${escapeHtml(u.warning_minutes ?? "")}" placeholder="${escapeHtml(t("unit_warning_minutes"))}" aria-label="${escapeHtml(t("unit_warning_minutes"))}">
        <label><input class="u-print" type="checkbox"${u.print_enabled ? " checked" : ""}> ${escapeHtml(t("unit_print"))}</label>
        <label><input class="u-kds" type="checkbox"${u.kds_enabled ? " checked" : ""}> ${escapeHtml(t("unit_kds"))}</label>
        <label><input class="u-default" type="checkbox"${u.is_default ? " checked disabled" : ""}> ${escapeHtml(t("unit_default"))}</label>
        <button class="btn btn-sm" data-unit-action="save">${escapeHtml(t("save"))}</button>
        ${u.is_default ? "" : `<button class="btn btn-sm btn-danger" data-unit-action="delete">${escapeHtml(t("delete"))}</button>`}
      </div>`
    )
    .join("");
}

async function loadUnits() {
  const res = await fetch("/api/production-units", { headers: OpUI.authHeaders() });
  if (OpUI.handleUnauthorized(res)) return;
  units = res.ok ? (await res.json()).units || [] : [];
  renderUnits();
}

async function loadAutoTickets() {
  const res = await fetch("/api/production-units/settings", { headers: OpUI.authHeaders() });
  if (!res.ok) return;
  document.getElementById("autoTickets").checked = Boolean((await res.json()).auto_kitchen_tickets);
}

document.getElementById("autoTickets").addEventListener("change", async (event) => {
  const box = event.target;
  const wanted = box.checked;
  const result = await OpUI.api("PATCH", "/api/production-units/settings", {
    auto_kitchen_tickets: wanted,
  });
  if (result.ok) {
    OpUI.showMsg("msg", t("auto_tickets_saved"));
  } else {
    box.checked = !wanted;
    OpUI.showMsg("msg", result.error || t("operation_failed"), true);
  }
});

document.getElementById("unitForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const data = Object.fromEntries(new FormData(form).entries());
  const body = { name: (data.name || "").trim(), station_kind: data.station_kind };
  if (!body.name) {
    if (window.RManForms) window.RManForms.showFieldError(form.querySelector('[name="name"]'), t("unit_enter_name"));
    return OpUI.showMsg("msg", t("unit_enter_name"), true);
  }
  if (data.name_en && data.name_en.trim()) body.name_en = data.name_en.trim();
  if (data.printer_key && data.printer_key.trim()) body.printer_key = data.printer_key.trim();
  if (data.warning_minutes) body.warning_minutes = Number(data.warning_minutes);
  const result = await OpUI.api("POST", "/api/production-units", body);
  if (result.ok) {
    OpUI.showMsg("msg", t("unit_added"));
    form.reset();
    await loadUnits();
  } else {
    OpUI.showMsg("msg", result.error || t("operation_failed"), true);
  }
});

document.getElementById("unitsList").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-unit-action]");
  if (!button) return;
  const row = button.closest(".unit-row");
  const id = row.dataset.unitId;

  if (button.dataset.unitAction === "delete") {
    if (!confirm(t("unit_delete_confirm"))) return;
    const result = await OpUI.api("DELETE", `/api/production-units/${id}`);
    if (result.ok) {
      OpUI.showMsg("msg", t(result.data.deactivated ? "unit_deactivated" : "unit_deleted"));
      await loadUnits();
    } else {
      OpUI.showMsg("msg", result.error || t("operation_failed"), true);
    }
    return;
  }

  const name = row.querySelector(".u-name").value.trim();
  if (!name) return OpUI.showMsg("msg", t("unit_enter_name"), true);
  const printerKey = row.querySelector(".u-printer").value.trim();
  const warning = row.querySelector(".u-warning").value.trim();
  const body = {
    name,
    name_en: row.querySelector(".u-name-en").value.trim() || null,
    station_kind: row.querySelector(".u-kind").value,
    printer_key: printerKey || null,
    warning_minutes: warning ? Number(warning) : null,
    print_enabled: row.querySelector(".u-print").checked,
    kds_enabled: row.querySelector(".u-kds").checked,
  };
  const result = await OpUI.api("PATCH", `/api/production-units/${id}`, body);
  if (result.ok) {
    OpUI.showMsg("msg", t("unit_updated"));
    await loadUnits();
  } else {
    OpUI.showMsg("msg", result.error || t("operation_failed"), true);
  }
});

// ---- cancel and recall reasons ----

let cancelReasons = [];

async function loadCancelReasons() {
  const res = await fetch("/api/cancel-reasons?include_inactive=1", { headers: OpUI.authHeaders() });
  if (OpUI.handleUnauthorized(res)) return;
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

// Preselects the stock choice in the cancel dialog; the server still asks for
// an explicit mode in the request.
const DEFAULT_MODES = [
  ["", "cancel_reason_default_none"],
  ["return", "cancel_reason_default_return"],
  ["waste", "cancel_reason_default_waste"],
];

function renderCancelReasons() {
  const list = document.getElementById("cancelReasonsList");
  if (!list) return;
  list.innerHTML = cancelReasons
    .map(
      (r) => `<div class="unit-row reasons">
        <code dir="ltr">${escapeHtml(r.code)}</code>
        <input class="r-name" type="text" maxlength="80" value="${escapeHtml(r.name)}" aria-label="${escapeHtml(t("name"))}">
        <input class="r-name-en" type="text" maxlength="80" value="${escapeHtml(r.name_en || "")}" placeholder="${escapeHtml(t("name_en"))}" aria-label="${escapeHtml(t("name_en"))}">
        <select class="r-usage" aria-label="${escapeHtml(t("cancel_reason_usage"))}">${selectOptions(REASON_USAGES, r.usage || "cancel")}</select>
        <select class="r-default" aria-label="${escapeHtml(t("cancel_reason_default_mode"))}">${selectOptions(DEFAULT_MODES, r.default_mode || "")}</select>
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
  if (!body.code || !body.name) return OpUI.showMsg("msg", t("cancel_reason_add"), true);
  if (data.name_en && data.name_en.trim()) body.name_en = data.name_en.trim();
  body.requires_manager = Boolean(data.requires_manager);
  body.usage = data.usage || "cancel";
  const result = await OpUI.api("POST", "/api/cancel-reasons", body);
  if (result.ok) {
    OpUI.showMsg("msg", t("cancel_reason_added"));
    form.reset();
    await loadCancelReasons();
  } else {
    OpUI.showMsg("msg", result.error || t("operation_failed"), true);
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
    default_mode: row.querySelector(".r-default").value || null,
  };
  if (!body.name) return OpUI.showMsg("msg", t("cancel_reason_add"), true);
  const result = await OpUI.api("PATCH", `/api/cancel-reasons/${button.dataset.reasonId}`, body);
  if (result.ok) {
    OpUI.showMsg("msg", t("cancel_reason_updated"));
    await loadCancelReasons();
  } else {
    OpUI.showMsg("msg", result.error || t("operation_failed"), true);
  }
});

// ---- opening and closing checklists ----

let checklists = [];

async function loadChecklists() {
  const res = await fetch("/api/checklists", { headers: OpUI.authHeaders() });
  if (OpUI.handleUnauthorized(res)) return;
  checklists = res.ok ? (await res.json()).checklists || [] : [];
  renderChecklists();
}

function renderChecklists() {
  const wrap = document.getElementById("checklistsWrap");
  if (!wrap) return;
  wrap.innerHTML = checklists
    .map((list) => {
      const titleKey = list.kind === "opening" ? "checklist_kind_opening" : "checklist_kind_closing";
      const rows = (list.items || [])
        .map(
          (item) => `<div class="unit-row checklist" data-item-id="${escapeHtml(item.id)}">
            <input class="c-label" type="text" maxlength="120" value="${escapeHtml(item.label)}" aria-label="${escapeHtml(t("checklist_item_label"))}">
            <input class="c-label-en" type="text" maxlength="120" value="${escapeHtml(item.label_en || "")}" placeholder="${escapeHtml(t("name_en"))}" aria-label="${escapeHtml(t("name_en"))}">
            <label><input class="c-mandatory" type="checkbox"${item.is_mandatory ? " checked" : ""}> ${escapeHtml(t("checklist_mandatory"))}</label>
            <label><input class="c-active" type="checkbox"${item.is_active ? " checked" : ""}> ${escapeHtml(t("checklist_active"))}</label>
            <button class="btn btn-sm" data-checklist-action="save-item">${escapeHtml(t("save"))}</button>
            <button class="btn btn-sm btn-danger" data-checklist-action="hide-item">${escapeHtml(t("delete"))}</button>
          </div>`
        )
        .join("");
      return `<div class="checklist-block" data-list-id="${escapeHtml(list.id)}">
        <h3 style="margin:.6rem 0 .2rem;font-size:1rem">${escapeHtml(t(titleKey))}</h3>
        ${rows || `<p class="muted">${escapeHtml(t("checklist_no_items"))}</p>`}
        <form class="form-row checklist-add" data-list-id="${escapeHtml(list.id)}">
          <label class="field"><span>${escapeHtml(t("checklist_item_label"))}</span>
            <input name="label" required maxlength="120">
          </label>
          <label class="field"><span>${escapeHtml(t("name_en"))}</span>
            <input name="label_en" maxlength="120">
          </label>
          <label class="field" style="flex-direction:row;align-items:center;gap:.5rem">
            <input type="checkbox" name="is_mandatory">
            <span>${escapeHtml(t("checklist_mandatory"))}</span>
          </label>
          <button class="btn" type="submit">${escapeHtml(t("checklist_add_item"))}</button>
        </form>
      </div>`;
    })
    .join("");
}

document.getElementById("checklistsWrap").addEventListener("submit", async (event) => {
  const form = event.target.closest("form.checklist-add");
  if (!form) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form).entries());
  const label = (data.label || "").trim();
  if (!label) return OpUI.showMsg("msg", t("checklist_item_label"), true);
  const body = { label, is_mandatory: Boolean(data.is_mandatory) };
  if (data.label_en && data.label_en.trim()) body.label_en = data.label_en.trim();
  const result = await OpUI.api("POST", `/api/checklists/${form.dataset.listId}/items`, body);
  if (result.ok) {
    OpUI.showMsg("msg", t("checklist_item_added"));
    await loadChecklists();
  } else {
    OpUI.showMsg("msg", result.error || t("operation_failed"), true);
  }
});

document.getElementById("checklistsWrap").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-checklist-action]");
  if (!button) return;
  const row = button.closest(".unit-row");
  const itemId = row.dataset.itemId;
  if (button.dataset.checklistAction === "hide-item") {
    if (!confirm(t("checklist_hide_confirm"))) return;
    const result = await OpUI.api("DELETE", `/api/checklists/items/${itemId}`);
    if (result.ok) {
      OpUI.showMsg("msg", t("checklist_item_hidden"));
      await loadChecklists();
    } else {
      OpUI.showMsg("msg", result.error || t("operation_failed"), true);
    }
    return;
  }
  const label = row.querySelector(".c-label").value.trim();
  if (!label) return OpUI.showMsg("msg", t("checklist_item_label"), true);
  const body = {
    label,
    label_en: row.querySelector(".c-label-en").value.trim() || null,
    is_mandatory: row.querySelector(".c-mandatory").checked,
    is_active: row.querySelector(".c-active").checked,
  };
  const result = await OpUI.api("PATCH", `/api/checklists/items/${itemId}`, body);
  if (result.ok) {
    OpUI.showMsg("msg", t("checklist_item_saved"));
    await loadChecklists();
  } else {
    OpUI.showMsg("msg", result.error || t("operation_failed"), true);
  }
});

// ---- aggregator channels (Atlas phase 10) ----

let aggChannels = [];
let aggMenuItems = [];

const AGG_PROVIDERS = {
  hungerstation: "HungerStation",
  jahez: "Jahez",
  talabat: "Talabat",
};

function renderAggChannels() {
  const list = document.getElementById("aggChannels");
  if (!list) return;
  list.innerHTML = aggChannels.length
    ? aggChannels
        .map(
          (c) => `<div class="unit-row agg" data-channel-id="${escapeHtml(c.id)}">
            <strong>${escapeHtml(AGG_PROVIDERS[c.provider] || c.provider)}</strong>
            <input class="a-webhook" type="url" maxlength="300" dir="ltr" value="${escapeHtml(c.webhook_url || "")}" placeholder="https://" aria-label="${escapeHtml(t("agg_webhook"))}">
            <label><input class="a-enabled" type="checkbox"${c.is_enabled ? " checked" : ""}> ${escapeHtml(t("agg_enabled"))}</label>
            <span class="muted">${escapeHtml(t("agg_mapped_count", { count: c.mapped_items || 0 }))}</span>
            <button class="btn btn-sm" type="button" data-agg-action="save">${escapeHtml(t("save"))}</button>
            <button class="btn btn-sm btn-secondary" type="button" data-agg-action="key">${escapeHtml(t("agg_new_key"))}</button>
          </div>`
        )
        .join("")
    : `<p class="muted">${escapeHtml(t("agg_none"))}</p>`;
}

function fillAggChannelSelect() {
  const select = document.getElementById("aggMapChannel");
  if (!select) return;
  const current = select.value;
  select.innerHTML = aggChannels
    .map(
      (c) =>
        `<option value="${escapeHtml(c.id)}">${escapeHtml(AGG_PROVIDERS[c.provider] || c.provider)}</option>`
    )
    .join("");
  if (aggChannels.some((c) => c.id === current)) select.value = current;
}

function fillAggMenuSelect() {
  const select = document.querySelector("#aggMapForm select[name=menu_item_id]");
  if (!select) return;
  select.innerHTML = aggMenuItems.length
    ? aggMenuItems
        .map(
          (item) =>
            `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`
        )
        .join("")
    : `<option value="">${escapeHtml(t("agg_no_items"))}</option>`;
}

async function loadAggMenuItems() {
  const res = await fetch("/api/menu", { headers: OpUI.authHeaders() });
  if (OpUI.handleUnauthorized(res)) return;
  const data = res.ok ? await res.json() : {};
  aggMenuItems = (data.categories || [])
    .flatMap((category) => category.items || [])
    .map((item) => ({ id: item.id, name: item.name }));
  fillAggMenuSelect();
}

async function loadAggChannels() {
  const res = await fetch("/api/aggregators", { headers: OpUI.authHeaders() });
  if (OpUI.handleUnauthorized(res)) return;
  aggChannels = res.ok ? (await res.json()).channels || [] : [];
  renderAggChannels();
  fillAggChannelSelect();
  await loadAggMaps();
}

async function loadAggMaps() {
  const wrap = document.getElementById("aggMapsWrap");
  const select = document.getElementById("aggMapChannel");
  if (!wrap || !select) return;
  const channelId = select.value;
  if (!channelId) {
    wrap.innerHTML = `<p class="muted">${escapeHtml(t("agg_map_empty"))}</p>`;
    return;
  }
  const res = await fetch(`/api/aggregators/${encodeURIComponent(channelId)}/map`, {
    headers: OpUI.authHeaders(),
  });
  if (OpUI.handleUnauthorized(res)) return;
  const items = res.ok ? (await res.json()).items || [] : [];
  wrap.innerHTML = items.length
    ? items
        .map(
          (row) => `<div class="map-row">
            <span dir="ltr">${escapeHtml(row.external_item_id)}</span>
            <span>${escapeHtml(row.item_name)}</span>
          </div>`
        )
        .join("")
    : `<p class="muted">${escapeHtml(t("agg_map_empty"))}</p>`;
}

function showAggKey(key) {
  const box = document.getElementById("aggKeyBox");
  if (!box) return;
  box.className = "alert alert-success show";
  box.innerHTML = `<div>${escapeHtml(t("agg_key_once"))}</div><div class="key-box">${escapeHtml(key)}</div>`;
}

async function createAggChannel(provider, webhookUrl) {
  const result = await OpUI.api("POST", "/api/aggregators", {
    provider,
    webhook_url: webhookUrl || null,
  });
  if (!result.ok) return OpUI.showMsg("msg", result.error || t("operation_failed"), true);
  showAggKey(result.data.api_key);
  OpUI.showMsg("msg", t("agg_saved"));
  await loadAggChannels();
}

if (document.getElementById("aggChannelForm")) {
  document.getElementById("aggChannelForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target).entries());
    await createAggChannel(String(data.provider || ""), (data.webhook_url || "").trim());
  });

  document.getElementById("aggChannels").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-agg-action]");
    if (!button) return;
    const row = button.closest("[data-channel-id]");
    const id = row.dataset.channelId;
    const channel = aggChannels.find((c) => c.id === id);
    if (!channel) return;
    if (button.dataset.aggAction === "key") {
      if (!confirm(t("agg_new_key_confirm"))) return;
      await createAggChannel(channel.provider, row.querySelector(".a-webhook").value.trim());
      return;
    }
    const result = await OpUI.api("PATCH", `/api/aggregators/${id}`, {
      is_enabled: row.querySelector(".a-enabled").checked,
      webhook_url: row.querySelector(".a-webhook").value.trim() || null,
    });
    if (!result.ok) return OpUI.showMsg("msg", result.error || t("operation_failed"), true);
    OpUI.showMsg("msg", t("agg_saved"));
    await loadAggChannels();
  });

  const aggMapChannel = document.getElementById("aggMapChannel");
  if (aggMapChannel) aggMapChannel.addEventListener("change", loadAggMaps);

  document.getElementById("aggMapForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target).entries());
    const channelId = String(data.channel_id || "");
    const externalItemId = String(data.external_item_id || "").trim();
    if (!channelId || !externalItemId || !data.menu_item_id) {
      return OpUI.showMsg("msg", t("agg_map_required"), true);
    }
    const result = await OpUI.api("PUT", `/api/aggregators/${channelId}/map`, {
      external_item_id: externalItemId,
      menu_item_id: data.menu_item_id,
    });
    if (!result.ok) return OpUI.showMsg("msg", result.error || t("operation_failed"), true);
    OpUI.showMsg("msg", t("agg_mapped_ok"));
    event.target.reset();
    await loadAggChannels();
  });
}

async function loadShiftSettings() {
  const box = document.getElementById("blindCount");
  if (!box) return;
  try {
    const res = await fetch("/api/settings/shifts", { headers: OpUI.authHeaders() });
    if (!res.ok) return;
    const data = await res.json();
    box.checked = data.blind_count === true;
  } catch (err) {
    /* the page still works with the default (off) */
  }
}

function wireShiftSettings() {
  const box = document.getElementById("blindCount");
  if (!box) return;
  box.addEventListener("change", async () => {
    try {
      OpUI.saveStatus("msg", "saving");
      const result = await OpUI.api("PATCH", "/api/settings/shifts", { blind_count: box.checked });
      if (!result.ok) throw new Error(result.error || t("operation_failed"));
      OpUI.saveStatus("msg", "saved", t("shift_blind_saved"));
      await loadShiftSettings();
    } catch (err) {
      OpUI.saveStatus("msg", "error", err.message || t("operation_failed"));
      await loadShiftSettings();
    }
  });
}

let accountEmail = "";

async function loadAccountEmail() {
  const box = document.getElementById("accountEmailCurrent");
  if (!box) return;
  try {
    const res = await fetch("/api/auth/me", { headers: OpUI.authHeaders() });
    if (res.ok) {
      const data = await res.json();
      accountEmail = (data.user && data.user.email) || "";
    }
  } catch (err) {
    /* keep the text as it is */
  }
  renderAccountEmail();
}

function renderAccountEmail() {
  const box = document.getElementById("accountEmailCurrent");
  if (!box) return;
  box.textContent = accountEmail
    ? t("account_email_current", { email: accountEmail })
    : t("account_email_none");
  const input = document.querySelector('#accountEmailForm input[name="email"]');
  if (input && !input.value && accountEmail) input.value = accountEmail;
}

function wireAccountEmail() {
  const form = document.getElementById("accountEmailForm");
  if (!form) return;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());
    const result = await OpUI.api("PATCH", "/api/auth/email", {
      email: data.email,
      password: data.password,
    });
    if (!result.ok) return OpUI.showMsg("msg", result.error || t("operation_failed"), true);
    const sent = Boolean(result.data && result.data.verification_email_sent);
    OpUI.showMsg("msg", t(sent ? "account_email_saved" : "account_email_saved_unverified"));
    const pass = form.querySelector('input[name="password"]');
    if (pass) pass.value = "";
    accountEmail = (result.data && result.data.email) || accountEmail;
    renderAccountEmail();
  });
  const verifyBtn = document.getElementById("sendVerifyBtn");
  if (verifyBtn) {
    verifyBtn.addEventListener("click", async () => {
      const result = await OpUI.api("POST", "/api/auth/verify-email/send", {});
      if (!result.ok) return OpUI.showMsg("msg", result.error || t("operation_failed"), true);
      OpUI.showMsg("msg", t("verify_resend_sent"));
    });
  }
}

// Role-based access is enforced once by the page guard in nav.js.
if (!OpUI.currentUser()) {
  window.location.href = "/login.html";
} else {
  document.getElementById("unitKindSelect").innerHTML = stationChoices();
  loadUnits();
  loadAutoTickets();
  loadShiftSettings();
  wireShiftSettings();
  loadAccountEmail();
  wireAccountEmail();
  loadCancelReasons();
  loadChecklists();
  loadAggMenuItems().then(loadAggChannels);
}

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    renderUnits();
    renderCancelReasons();
    renderChecklists();
    renderAggChannels();
    renderAccountEmail();
    const kindSelect = document.getElementById("unitKindSelect");
    if (kindSelect) kindSelect.innerHTML = stationChoices(kindSelect.value);
  });
}
