"use strict";

let selectedStation = "all";
function setStation(station) {
  selectedStation = station;
  loadOrders();
}

// The course filter. A course is a label the manager puts on a menu item
// (starters, mains...), and the server sends it with each line. It narrows what
// the station is looking at; it never starts a course by itself.
let selectedCourse = "all";
function setCourse(course) {
  selectedCourse = course;
  renderBoard(cachedOrders);
}
function itemCourse(it) {
  return it.course || "";
}

// i18n.js is a separate script: read the language defensively so the board still
// renders (in Arabic names) if it has not loaded.
function currentLang() {
  return typeof getLang === "function" ? getLang() : "ar";
}

// A line belongs to its production unit; an old line with no unit falls back to
// its category's station, so the screen keeps working on history.
function unitKey(item) {
  return item.production_unit_id || `legacy:${item.station || "kitchen"}`;
}

function unitLabel(item) {
  if (item.production_unit_id) {
    const en = currentLang() === "en" && item.production_unit_name_en;
    return en || item.production_unit_name || item.station || "kitchen";
  }
  const key = `station_${item.station || "kitchen"}`;
  const label = t(key);
  return label === key ? item.station || "kitchen" : label;
}

function authHeaders(extra = {}) {
  const token = localStorage.getItem("access_token");
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

function currentUserId() {
  const token = localStorage.getItem("access_token");
  if (!token) return null;
  try {
    const base64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    const payload = JSON.parse(atob(padded));
    return payload.id || payload.sub || null;
  } catch (err) {
    return null;
  }
}

function handleUnauthorized(res) {
  if (res && res.status === 401) {
    localStorage.removeItem("access_token");
    window.location.href = "/login.html";
    return true;
  }
  return false;
}

const SLA_MINUTES = { pending: 5, confirmed: 3, preparing: 10, ready: 5 };

function ageMinutes(order) {
  if (!order.created_at) return 0;
  return Math.floor((Date.now() - new Date(order.created_at).getTime()) / 60000);
}

function isOverdue(order) {
  const threshold = SLA_MINUTES[order.status];
  return threshold != null && ageMinutes(order) >= threshold;
}

function showKdsMessage(text, kind = "error") {
  const box = document.getElementById("kdsMsg");
  if (!box) return;
  box.textContent = text || "";
  box.style.display = text ? "block" : "none";
  const ok = kind === "ok";
  box.style.borderColor = ok ? "var(--ok,#15803d)" : "var(--danger,#b91c1c)";
  box.style.color = ok ? "var(--ok,#15803d)" : "var(--danger,#b91c1c)";
  box.setAttribute("role", ok ? "status" : "alert");
}

// Recall failures the server names explicitly; anything else uses the generic
// message.
const RECALL_ERROR_KEYS = {
  order_paid: "kds_err_paid",
  order_has_payment: "kds_err_has_payment",
  order_cancelled: "kds_err_cancelled",
  order_not_recallable: "kds_err_state",
  reason_required: "kds_recall_need_reason",
  invalid_reason_code: "kds_recall_reason_invalid",
  manager_required: "kds_recall_reason_invalid",
};

// After a recall the card moves to the preparing group. Keep it marked for a
// minute so staff can see where it went instead of thinking it vanished.
let highlightedRecall = null;

let cachedOrders = [];
// Average minutes per menu item over the last month, from the kitchen's own
// recorded times. The line shows it while the dish is still to be made.
let prepEstimates = new Map();

async function loadPrepEstimates() {
  try {
    const res = await fetch("/api/menu/prep-estimates", { headers: authHeaders() });
    if (handleUnauthorized(res)) return;
    if (!res.ok) return;
    const data = await res.json();
    prepEstimates = new Map(
      ((data && data.items) || []).map((row) => [row.menu_item_id, row.prep_minutes])
    );
    renderBoard(cachedOrders);
  } catch (err) {
    /* the board keeps its old times */
  }
}
const STATUS_ORDER = ["pending", "confirmed", "preparing", "ready", "served", "paid"];

// Coalesce bursts of WebSocket messages into one reload.
let reloadTimer = null;
function scheduleReload() {
  if (reloadTimer) return;
  reloadTimer = setTimeout(() => {
    reloadTimer = null;
    loadOrders();
  }, 120);
}
const RECALL_HIGHLIGHT_MS = 60000;

async function setOrderStatus(orderId, status, source, options = {}) {
  const button = options.button || null;
  if (button) button.disabled = true;
  try {
    const payload = { status, source };
    const cached = cachedOrders.find((o) => o.id === orderId);
    if (cached && cached.version) payload.version = cached.version;
    if (options.reason) payload.reason = options.reason;
    if (options.scope) payload.scope = options.scope;
    if (options.itemIds && options.itemIds.length) payload.item_ids = options.itemIds;
    if (options.reasonCode) payload.reason_code = options.reasonCode;
    const res = await fetch(`/api/orders/${orderId}/status`, {
      method: "PATCH",
      headers: { ...authHeaders({ "Content-Type": "application/json" }) },
      body: JSON.stringify(payload),
    });
    if (handleUnauthorized(res)) return false;
    if (res.ok) {
      if (source === "kds_recall") {
        const partial = options.scope === "items" && options.itemIds && options.itemIds.length
          ? { count: options.itemIds.length, total: options.totalLines || options.itemIds.length }
          : null;
        highlightedRecall = { id: orderId, until: Date.now() + RECALL_HIGHLIGHT_MS, scrolled: false, partial };
        showKdsMessage(
          partial
            ? t("kds_recall_partial_success", partial)
            : t("kds_recall_success", { id: orderId }),
          "ok"
        );
      } else {
        showKdsMessage("");
      }
      const order = cachedOrders.find((o) => o.id === orderId);
      let nextVersion = null;
      try {
        const body = await res.json();
        nextVersion = body && body.order ? body.order.version : null;
      } catch (_) {
        /* response has no JSON body */
      }
      if (order) {
        order.status = status;
        if (nextVersion) order.version = Number(nextVersion);
        else if (order.version) order.version += 1;
        // Re-render the whole board from cached orders so cards keep their
        // stable server order instead of jumping to the end of a group.
        renderBoard(cachedOrders);
        if (source === "kds_recall") {
          const card = findTicketCard(orderId);
          if (card && typeof card.scrollIntoView === "function") card.scrollIntoView({ block: "nearest" });
        }
      } else {
        loadOrders();
      }
      return true;
    }
    let code = null;
    let missingItems = [];
    try {
      const body = await res.json();
      code = body && body.error ? body.error.code : null;
      missingItems = (body && body.error && body.error.missing_items) || [];
    } catch (_) {
      /* body is not JSON */
    }
    let key = source === "kds_recall" && RECALL_ERROR_KEYS[code]
      ? RECALL_ERROR_KEYS[code]
      : "kds_update_failed";
    if (code === "checklist_incomplete") {
      const missing = missingItems.join(" / ");
      showKdsMessage(t("opening_checklist_required") + (missing ? " " + missing : ""));
    } else {
      showKdsMessage(t(key));
    }
    // The card on screen may be stale; reload it to show its real state.
    if (source === "kds_recall") loadOrders();
    return false;
  } catch (err) {
    if (offlineQueue) {
      const cached = cachedOrders.find((o) => o.id === orderId);
      // A recall made offline keeps its scope and reason too, otherwise the
      // replay sends a whole-ticket recall with no reason and the server
      // refuses it after the fact.
      offlineQueue.enqueueCheckout({
        orderId,
        restaurant_id: (function(){ try { return JSON.parse(localStorage.getItem("user")||"null")?.restaurant_id || null; } catch(e){ return null;} })(),
        status,
        source,
        reason: options.reason || null,
        reasonCode: options.reasonCode || null,
        scope: options.scope || null,
        itemIds: options.itemIds && options.itemIds.length ? options.itemIds : null,
        version: cached ? cached.version : null,
      });
      renderKdsSyncChip();
      showKdsMessage(t("kds_queued_offline"));
    } else {
      showKdsMessage(t("kds_update_failed"));
    }
    if (source === "kds_recall") loadOrders();
    return false;
  } finally {
    if (button && button.isConnected !== false) button.disabled = false;
  }
}

async function recallOrder(orderId, options, button) {
  return setOrderStatus(orderId, "preparing", "kds_recall", { ...options, button });
}

// After a recall the card stays marked for a minute. A partial recall says how
// many lines went back, so the kitchen knows the rest is still served.
function recallBadgeText() {
  if (highlightedRecall && highlightedRecall.partial) {
    return t("kds_partial_recalled_badge", highlightedRecall.partial);
  }
  return t("kds_recalled_badge");
}

// ---- per-line readiness ----------------------------------------------------
// Each line moves on its own: the bar can finish its drinks while the kitchen
// still cooks. The order status stays as it is; the card shows a unit counter.
const ITEM_NEXT = {
  pending: { status: "preparing", labelKey: "item_start" },
  preparing: { status: "ready", labelKey: "item_ready" },
  ready: { status: "served", labelKey: "item_serve" },
};
const ITEM_STATUS_KEY = {
  pending: "item_status_pending",
  preparing: "item_status_preparing",
  ready: "item_status_ready",
  served: "item_status_served",
  cancelled: "item_status_cancelled",
};

function itemStatusLabel(status) {
  return t(ITEM_STATUS_KEY[status] || "item_status_pending");
}

async function setItemStatus(orderId, itemId, status, button) {
  if (button) button.disabled = true;
  try {
    const res = await fetch(`/api/orders/${orderId}/items/${itemId}/status`, {
      method: "PATCH",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ status, source: "kds" }),
    });
    if (handleUnauthorized(res)) return false;
    if (!res.ok) {
      showKdsMessage(t("kds_update_failed"));
      return false;
    }
    showKdsMessage("");
    loadOrders();
    return true;
  } catch (err) {
    showKdsMessage(t("kds_update_failed"));
    return false;
  } finally {
    if (button && button.isConnected !== false) button.disabled = false;
  }
}

async function markUnitReady(orderId, unitId, itemIds, button) {
  if (button) button.disabled = true;
  try {
    const body = unitId
      ? { status: "ready", production_unit_id: unitId, source: "kds" }
      : { status: "ready", item_ids: itemIds, source: "kds" };
    const res = await fetch(`/api/orders/${orderId}/items/status`, {
      method: "PATCH",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(body),
    });
    if (handleUnauthorized(res)) return false;
    if (!res.ok) {
      showKdsMessage(t("kds_update_failed"));
      return false;
    }
    showKdsMessage("");
    loadOrders();
    return true;
  } catch (err) {
    showKdsMessage(t("kds_update_failed"));
    return false;
  } finally {
    if (button && button.isConnected !== false) button.disabled = false;
  }
}

// The reasons come from the restaurant's own list, so the report can group by
// reason instead of reading free text. Loaded once per screen.
let cancelReasons = null;
async function loadCancelReasons() {
  if (cancelReasons) return cancelReasons;
  try {
    const res = await fetch("/api/cancel-reasons?usage=cancel", { headers: authHeaders() });
    if (handleUnauthorized(res)) return [];
    const data = res.ok ? await res.json() : null;
    cancelReasons = (data && data.reasons) || [];
  } catch (err) {
    cancelReasons = [];
  }
  return cancelReasons;
}

// The recall dialog lists only the reasons this restaurant keeps for recalls,
// loaded once per screen.
let recallReasons = null;
async function loadRecallReasons() {
  if (recallReasons) return recallReasons;
  try {
    const res = await fetch("/api/cancel-reasons?usage=recall", { headers: authHeaders() });
    if (handleUnauthorized(res)) return [];
    const data = res.ok ? await res.json() : null;
    recallReasons = (data && data.reasons) || [];
  } catch (err) {
    recallReasons = [];
  }
  return recallReasons;
}

// Cancel one line. The chef decides what happens to its stock: keep it as is,
// send all of it back, count it as waste, or return only part of it.
function openCancelItemDialog(order, item) {
  const backdrop = el("div", { id: "cancelItemBackdrop", className: "rman-modal-backdrop open" });
  const dialog = el("div", { id: "cancelItemDialog", className: "rman-modal open" });
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.style.width = "min(440px, 92vw)";

  dialog.append(
    el("div", { className: "rman-modal-head" }, [
      el("h2", { className: "rman-modal-title", text: t("item_cancel_title", { name: item.name || "" }) }),
    ])
  );

  // After confirmation the materials are already out of stock, so the chef
  // must pick return or waste. Before it, keep is still a valid choice.
  const requiresChoice = Boolean(order.status) && order.status !== "pending";
  const reasonPick = el("select", { style: "width:100%;padding:0.4rem;border:1px solid var(--border);border-radius:8px;font-family:inherit" });
  const noReason = el("option", { text: t("item_cancel_reason_none") });
  noReason.value = "";
  reasonPick.append(noReason);
  dialog.append(el("label", { text: t("item_cancel_reason_pick"), style: "display:block;font-size:0.85rem;margin:0.5rem 0 0.25rem" }));
  dialog.append(reasonPick);
  const reasonDefaultMode = new Map();
  loadCancelReasons().then((reasons) => {
    const en = currentLang() === "en";
    for (const r of reasons) {
      const option = el("option", { text: (en && r.name_en) || r.name });
      option.value = r.code;
      reasonPick.append(option);
      if (r.default_mode) reasonDefaultMode.set(r.code, r.default_mode);
    }
  });

  const reason = el("textarea", { style: "width:100%;padding:0.5rem;border:1px solid var(--border);border-radius:8px;font-family:inherit;box-sizing:border-box" });
  reason.setAttribute("rows", "2");
  reason.setAttribute("maxlength", "300");
  reason.setAttribute("placeholder", t("item_cancel_reason"));
  dialog.append(el("label", { text: t("item_cancel_reason"), style: "display:block;font-size:0.85rem;margin:0.5rem 0 0.25rem" }));
  dialog.append(reason);

  const disposition = el("select", { style: "width:100%;padding:0.4rem;border:1px solid var(--border);border-radius:8px;font-family:inherit" });
  if (requiresChoice) {
    const pick = el("option", { text: t("item_cancel_choose") });
    pick.value = "";
    disposition.append(pick);
  }
  const modeChoices = requiresChoice
    ? [["return", "item_cancel_return"], ["waste", "item_cancel_waste"]]
    : [["return", "item_cancel_return"], ["waste", "item_cancel_waste"], ["keep", "item_cancel_keep"]];
  for (const [value, key] of modeChoices) {
    const option = el("option", { text: t(key) });
    option.value = value;
    disposition.append(option);
  }
  dialog.append(el("label", { text: t("item_cancel_disposition"), style: "display:block;font-size:0.85rem;margin:0.5rem 0 0.25rem" }));
  dialog.append(disposition);

  const returnedLabel = el("label", {
    text: t("item_cancel_returned_qty", { qty: item.quantity || 1 }),
    style: "display:none;font-size:0.85rem;margin:0.5rem 0 0.25rem",
  });
  const returned = el("input", { type: "number", style: "display:none;width:100%;padding:0.4rem;border:1px solid var(--border);border-radius:8px;font-family:inherit" });
  returned.min = "0";
  returned.max = String(item.quantity || 1);
  returned.step = "0.001";
  returned.value = String(item.quantity || 1);
  dialog.append(returnedLabel, returned);

  const syncReturned = () => {
    const partial = disposition.value === "return";
    returnedLabel.style.display = partial ? "block" : "none";
    returned.style.display = partial ? "block" : "none";
  };
  disposition.addEventListener("change", syncReturned);
  // A reason may name the usual choice (kitchen mistake -> waste). It only
  // preselects; the chef can still change it before confirming.
  reasonPick.addEventListener("change", () => {
    const preset = reasonDefaultMode.get(reasonPick.value);
    if (requiresChoice && !disposition.value && preset) {
      disposition.value = preset;
      syncReturned();
    }
  });
  syncReturned();

  const actions = el("div", { style: "display:flex;gap:0.5rem;justify-content:flex-end;margin-top:1rem" });
  const close = () => {
    backdrop.remove();
    dialog.remove();
  };
  // Full-size dialog buttons: the line-row chip style is too small here, and the
  // confirm is the one action that removes food, so it reads as dangerous.
  const cancelBtn = el("button", {
    type: "button",
    text: t("kds_cancel"),
    style: "padding:0.4rem 0.9rem;border-radius:8px;border:1px solid var(--border-strong,#cfc9bd);background:var(--surface,#fff);color:var(--text,#1c1917);cursor:pointer;font-family:inherit",
  });
  const confirmBtn = el("button", {
    type: "button",
    text: t("item_cancel_confirm"),
    style: "padding:0.4rem 0.9rem;border-radius:8px;border:none;background:var(--danger,#b91c1c);color:var(--accent-on,#fff);cursor:pointer;font-family:inherit;font-weight:600",
  });
  cancelBtn.addEventListener("click", close);
  backdrop.addEventListener("click", close);
  confirmBtn.addEventListener("click", async () => {
    if (requiresChoice && (disposition.value !== "return" && disposition.value !== "waste")) {
      showKdsMessage(t("item_cancel_need_disposition"));
      return;
    }
    confirmBtn.disabled = true;
    try {
      const payload = {
        reason: reason.value.trim() || undefined,
        reason_code: reasonPick.value || undefined,
        disposition: disposition.value,
        source: "kds",
      };
      if (disposition.value === "return") {
        const value = Number(returned.value);
        if (!Number.isFinite(value) || value < 0 || value > Number(item.quantity || 1)) {
          showKdsMessage(t("item_cancel_failed"));
          return;
        }
        payload.returned_qty = value;
      }
      const res = await fetch(`/api/orders/${order.id}/items/${item.id}/cancel`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(payload),
      });
      if (handleUnauthorized(res)) return;
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const code = body && body.error ? body.error.code : null;
        showKdsMessage(
          code === "disposition_required" ? t("item_cancel_need_disposition") : t("item_cancel_failed")
        );
        return;
      }
      close();
      showKdsMessage(t("item_cancel_done"), "ok");
      loadOrders();
    } catch (err) {
      showKdsMessage(t("item_cancel_failed"));
    } finally {
      confirmBtn.disabled = false;
    }
  });
  actions.append(cancelBtn, confirmBtn);
  dialog.append(actions);
  document.body.append(backdrop, dialog);
}

async function lockTicket(orderId) {
  try {
    const res = await fetch(`/api/orders/${orderId}/lock`, { method: "POST", headers: authHeaders() });
    if (handleUnauthorized(res)) return false;
    if (!res.ok) { showKdsMessage(t("kds_lock_failed")); return false; }
    const body = await res.json().catch(() => ({}));
    updateCachedOrder(orderId, { locked_by: body.locked_by, locked_by_name: body.locked_by_name, locked_at: body.locked_at });
    showKdsMessage(t("kds_lock_ok"), "ok");
    scheduleReload();
    return true;
  } catch (err) {
    showKdsMessage(t("kds_lock_failed"));
    return false;
  }
}

async function unlockTicket(orderId) {
  try {
    const res = await fetch(`/api/orders/${orderId}/lock`, { method: "DELETE", headers: authHeaders() });
    if (handleUnauthorized(res)) return false;
    if (!res.ok) { showKdsMessage(t("kds_lock_failed")); return false; }
    updateCachedOrder(orderId, { locked_by: null, locked_by_name: null, locked_at: null });
    showKdsMessage(t("kds_unlock_ok"), "ok");
    scheduleReload();
    return true;
  } catch (err) {
    showKdsMessage(t("kds_lock_failed"));
    return false;
  }
}

async function flushOfflineQueue() {
  if (!offlineQueue) return;
  if (!offlineQueue.getPending().length) return;
  await offlineQueue.sync();
  if (offlineQueue.getPending().length === 0) showKdsMessage(t("kds_queue_flushed"), "ok");
  renderKdsSyncChip();
}

function renderKdsSyncChip() {
  const chip = document.getElementById("kdsSyncChip");
  if (!chip) return;
  const pending = offlineQueue ? offlineQueue.getPending().length : 0;
  const failed = offlineQueue ? offlineQueue.getFailed().length : 0;
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  if (!pending && !failed && !offline) {
    chip.style.display = "none";
    chip.textContent = "";
    renderKdsFailedActions();
    return;
  }
  const parts = [];
  if (offline) parts.push(t("sync_chip_offline"));
  if (pending) parts.push(t("sync_chip_pending", { count: pending }));
  if (failed) parts.push(t("sync_chip_failed", { count: failed }));
  chip.style.display = "block";
  chip.textContent = parts.join(" · ");
  renderKdsFailedActions();
}

function renderKdsFailedActions() {
  const panel = document.getElementById("kdsSyncPanel");
  const list = document.getElementById("kdsFailedList");
  if (!panel || !list || !offlineQueue) return;
  const failed = offlineQueue.getFailed();
  panel.style.display = failed.length ? "block" : "none";
  list.innerHTML = "";
  failed.forEach((entry) => {
    const li = document.createElement("li");
    const info = document.createElement("span");
    const payload = entry.payload || {};
    info.textContent = `#${payload.orderId || "?"} · ${payload.status || ""} `;
    const reason = document.createElement("span");
    reason.className = "reason";
    reason.textContent = entry.last_error || "";
    info.appendChild(reason);
    const actions = document.createElement("span");
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn-secondary";
    retry.textContent = t("sync_retry");
    retry.addEventListener("click", () => {
      offlineQueue.retryFailed(entry.id);
      flushOfflineQueue().then(renderKdsSyncChip, renderKdsSyncChip);
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn-danger";
    remove.textContent = t("sync_remove");
    remove.addEventListener("click", () => {
      if (!confirm(t("kds_sync_remove_confirm"))) return;
      offlineQueue.removeFailed(entry.id);
      renderKdsSyncChip();
    });
    actions.append(retry, remove);
    li.append(info, actions);
    list.appendChild(li);
  });
}

function closeRecallDialog() {
  const backdrop = document.getElementById("recallDialogBackdrop");
  if (backdrop) backdrop.remove();
  const dialog = document.getElementById("recallDialog");
  if (dialog) dialog.remove();
  document.removeEventListener("keydown", onRecallDialogKey);
}

function onRecallDialogKey(event) {
  if (event.key === "Escape") closeRecallDialog();
}

// Ask before a recall. A ticket with more than one line asks for the scope:
// the whole order or only the lines that must be remade. A partial recall
// needs a reason, so the report can say why the food came back.
function openRecallDialog(order) {
  closeRecallDialog();
  const openLines = (order.items || []).filter((it) => it.status !== "cancelled");
  const multi = openLines.length > 1;
  const backdrop = el("div", { id: "recallDialogBackdrop", className: "rman-modal-backdrop open" });
  const dialog = el("div", { id: "recallDialog", className: "rman-modal open" });
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "recallDialogTitle");
  dialog.style.width = "min(480px, 94vw)";

  dialog.append(
    el("div", { className: "rman-modal-head" }, [
      el("h2", {
        id: "recallDialogTitle",
        className: "rman-modal-title",
        text: t("kds_recall_confirm_title", { id: order.id }),
      }),
    ])
  );
  dialog.append(
    el("p", { text: t("kds_recall_confirm_text"), style: "margin:0.5rem 0 0.75rem;line-height:1.6" })
  );

  let scope = "order";
  let reasonCode = "";
  const selected = new Set();
  let confirmBtn = null;
  let reasonLabel = null;

  const countLine = el("div", { style: "font-size:0.85rem;color:var(--muted,#78716c);margin:0.35rem 0 0.25rem" });
  const itemsBox = el("div", { style: "display:none" });
  const orderBtn = el("button", {
    type: "button",
    text: t("kds_recall_scope_order"),
    style: "flex:1;padding:0.55rem 0.5rem;border-radius:8px;border:1px solid var(--border-strong,#cfc9bd);background:var(--surface,#fff);color:var(--text,#1c1917);cursor:pointer;font-family:inherit;font-weight:600",
  });
  const linesBtn = el("button", {
    type: "button",
    text: t("kds_recall_scope_items"),
    style: "flex:1;padding:0.55rem 0.5rem;border-radius:8px;border:1px solid var(--border-strong,#cfc9bd);background:var(--surface,#fff);color:var(--text,#1c1917);cursor:pointer;font-family:inherit;font-weight:600",
  });

  const syncCount = () => {
    countLine.textContent = t("kds_recall_selected", { count: selected.size, total: openLines.length });
  };

  const checkboxes = [];
  for (const it of openLines) {
    const box = el("input", { type: "checkbox" });
    box.style.marginInlineEnd = "0.5rem";
    box.addEventListener("change", () => {
      if (box.checked) selected.add(it.id);
      else selected.delete(it.id);
      syncCount();
      syncConfirm();
    });
    checkboxes.push(box);
    const row = el("label", {
      style: "display:flex;align-items:center;gap:0.35rem;padding:0.4rem;border:1px solid var(--border,#e4e0d8);border-radius:8px;margin-bottom:0.3rem;cursor:pointer;font-size:0.9rem",
    });
    row.append(
      box,
      el("span", { text: it.name || t("item_fallback"), style: "flex:1" }),
      el("span", { text: t("item_unit", { qty: it.quantity || 1 }), style: "color:var(--muted,#78716c)" }),
      el("span", { className: `item-chip ${it.status || "pending"}`, text: itemStatusLabel(it.status || "pending") })
    );
    itemsBox.append(row);
  }
  const pickAllBtn = el("button", {
    type: "button",
    className: "item-btn",
    text: t("kds_recall_select_all"),
    style: "padding:0.25rem 0.5rem;border-radius:6px;border:1px solid var(--border,#e4e0d8);background:var(--surface,#fff);cursor:pointer;font-family:inherit;font-size:var(--fs-sm)",
  });
  pickAllBtn.addEventListener("click", () => {
    const allOn = selected.size === openLines.length;
    selected.clear();
    checkboxes.forEach((box, i) => {
      box.checked = !allOn;
      if (!allOn) selected.add(openLines[i].id);
    });
    pickAllBtn.textContent = allOn ? t("kds_recall_select_all") : t("kds_recall_clear");
    syncCount();
    syncConfirm();
  });

  if (multi) {
    dialog.append(
      el("label", {
        text: t("kds_recall_scope_label"),
        style: "display:block;font-size:0.85rem;margin-bottom:0.35rem",
      })
    );
    dialog.append(el("div", { style: "display:flex;gap:0.5rem" }, [orderBtn, linesBtn]));
    dialog.append(itemsBox);
  }

  reasonLabel = el("label", {
    text: t("kds_recall_reason_label"),
    style: "display:block;font-size:0.85rem;margin:0.75rem 0 0.25rem",
  });
  dialog.append(reasonLabel);

  const reasonChips = el("div", { style: "display:flex;flex-wrap:wrap;gap:0.35rem" });
  dialog.append(reasonChips);
  const chipButtons = new Map();
  const paintChip = (code) => {
    for (const [value, btn] of chipButtons) {
      const on = value === code;
      btn.style.background = on ? "var(--danger,#b91c1c)" : "var(--surface-2,#f5f3ef)";
      btn.style.color = on ? "var(--accent-on,#fff)" : "var(--text,#1c1917)";
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }
    reasonCode = code;
  };
  loadRecallReasons().then((reasons) => {
    if (!reasons.length) return;
    const en = currentLang() === "en";
    for (const r of reasons) {
      const chip = el("button", {
        type: "button",
        text: (en && r.name_en) || r.name,
        style: "padding:0.4rem 0.7rem;border-radius:999px;border:1px solid var(--border-strong,#cfc9bd);background:var(--surface-2,#f5f3ef);color:var(--text,#1c1917);cursor:pointer;font-family:inherit;font-size:var(--fs-sm)",
      });
      chip.setAttribute("aria-pressed", "false");
      chip.addEventListener("click", () => {
        paintChip(reasonCode === r.code ? "" : r.code);
        syncConfirm();
      });
      chipButtons.set(r.code, chip);
      reasonChips.append(chip);
    }
  });

  const noteInput = el("textarea", {
    id: "recallReason",
    style: "width:100%;padding:0.5rem;border:1px solid var(--border,#e4e0d8);border-radius:8px;font-family:inherit;box-sizing:border-box;margin-top:0.5rem",
  });
  noteInput.setAttribute("maxlength", "300");
  noteInput.setAttribute("rows", "2");
  noteInput.setAttribute("placeholder", t("kds_recall_reason_placeholder"));
  dialog.append(noteInput);

  const actions = el("div", { style: "display:flex;gap:0.5rem;justify-content:flex-end;margin-top:1rem" });
  const cancelBtn = el("button", {
    type: "button",
    id: "recallCancelBtn",
    text: t("kds_cancel"),
    style: "padding:0.4rem 0.9rem;border-radius:8px;border:1px solid var(--border-strong,#cfc9bd);background:var(--surface,#fff);color:var(--text,#1c1917);cursor:pointer;font-family:inherit",
  });
  confirmBtn = el("button", {
    type: "button",
    id: "recallConfirmBtn",
    text: t("kds_recall_confirm_btn"),
    style: "padding:0.4rem 0.9rem;border-radius:8px;border:none;background:var(--danger,#b91c1c);color:var(--accent-on,#fff);cursor:pointer;font-family:inherit;font-weight:600",
  });

  function syncConfirm() {
    if (!confirmBtn) return;
    // A recall always needs a reason, and a line recall needs at least one line.
    confirmBtn.disabled = !reasonCode || (scope === "items" && selected.size === 0);
    confirmBtn.style.opacity = confirmBtn.disabled ? "0.5" : "1";
    reasonLabel.textContent = t("kds_recall_reason_required");
  }

  const setScope = (next) => {
    scope = next;
    const paint = (btn, on) => {
      btn.style.background = on ? "var(--danger,#b91c1c)" : "var(--surface,#fff)";
      btn.style.color = on ? "var(--accent-on,#fff)" : "var(--text,#1c1917)";
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    };
    paint(orderBtn, scope === "order");
    paint(linesBtn, scope === "items");
    itemsBox.style.display = scope === "items" ? "block" : "none";
    if (scope === "items") {
      itemsBox.prepend(
        el("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:0.5rem;margin-top:0.65rem" }, [countLine, pickAllBtn])
      );
      syncCount();
    }
    syncConfirm();
  };

  if (multi) {
    orderBtn.addEventListener("click", () => setScope("order"));
    linesBtn.addEventListener("click", () => setScope("items"));
    setScope("order");
  } else {
    syncConfirm();
  }

  cancelBtn.addEventListener("click", closeRecallDialog);
  confirmBtn.addEventListener("click", async () => {
    if (scope === "items" && selected.size === 0) {
      showKdsMessage(t("kds_recall_need_items"));
      return;
    }
    if (!reasonCode) {
      showKdsMessage(t("kds_recall_need_reason"));
      return;
    }
    cancelBtn.disabled = true;
    confirmBtn.disabled = true;
    await recallOrder(
      order.id,
      {
        scope,
        itemIds: [...selected],
        reasonCode,
        reason: noteInput.value.trim(),
        totalLines: openLines.length,
      },
      confirmBtn
    );
    closeRecallDialog();
  });
  actions.append(cancelBtn, confirmBtn);
  dialog.append(actions);

  backdrop.addEventListener("click", closeRecallDialog);
  document.addEventListener("keydown", onRecallDialogKey);
  document.body.append(backdrop, dialog);
  confirmBtn.focus();
}

// The kitchen must be able to move a ticket forward from this screen; without
// these buttons the display was read-only and orders never left `pending`.
const NEXT_STATUS = {
  pending: { status: "confirmed", labelKey: "kds_confirm" },
  confirmed: { status: "preparing", labelKey: "kds_start" },
  preparing: { status: "ready", labelKey: "kds_ready" },
  ready: { status: "served", labelKey: "kds_serve" },
};

// CSP forbids inline handlers, so every node is built here and wired with
// addEventListener. Text goes through textContent, never innerHTML, because
// item names are staff-entered menu text.
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === "text") node.textContent = value;
    else if (key === "className") node.className = value;
    else if (key === "style") node.setAttribute("style", value);
    else if (key === "id") node.id = value;
    else if (key === "type") node.setAttribute("type", value);
    else if (key.startsWith("data-")) node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) {
    if (child !== undefined && child !== null) node.append(child);
  }
  return node;
}

function statusLabel(status) {
  return window.RManI18n && window.RManI18n.statusLabel
    ? window.RManI18n.statusLabel(status)
    : status;
}
// Colors come from the theme so the screen stays readable in dark mode.
const statusColors = {
  pending: "var(--muted)",
  confirmed: "var(--text)",
  preparing: "var(--warn)",
  ready: "var(--ok)",
  served: "var(--info)",
  paid: "var(--accent-strong)",
};
// Ticket header bars per mockup: dark navy for new/preparing, indigo for ready,
// red for a late ticket.
const HEADER_COLORS = {
  pending: "#3a3563",
  confirmed: "#3a3563",
  preparing: "#3d3766",
  ready: "#4338ca",
  served: "#4338ca",
  paid: "#4338ca",
};
function headerColor(status, overdue) {
  return overdue ? "#b91c1c" : (HEADER_COLORS[status] || "#3a3563");
}
function orderAgeText(order, overdue) {
  const mins = ageMinutes(order);
  return overdue
    ? t("kds_late_badge", { minutes: mins })
    : t("kds_age_minutes", { minutes: mins });
}

const offlineQueue = (typeof window !== "undefined" && window.OfflineQueue)
  ? new window.OfflineQueue({ storageKey: "rman-kds-queue", restaurantId: (function(){ try { return JSON.parse(localStorage.getItem("user")||"null")?.restaurant_id || null; } catch(e){ return null;} })() })
  : null;
if (offlineQueue) {
  offlineQueue.setCheckoutProcessor(async (payload) => {
    const res = await fetch(`/api/orders/${payload.orderId}/status`, {
      method: "PATCH",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        status: payload.status,
        source: payload.source || "kds",
        version: payload.version || undefined,
        reason: payload.reason || undefined,
        reason_code: payload.reasonCode || undefined,
        scope: payload.scope || undefined,
        item_ids: Array.isArray(payload.itemIds) && payload.itemIds.length ? payload.itemIds : undefined,
      }),
    });
    if (!res.ok) {
      const err = new Error("status failed");
      err.status = res.status;
      throw err;
    }
  });
}
let lastOrderSync = null;

async function loadOrders(since) {
  if (!localStorage.getItem("access_token")) {
    window.location.href = "/login.html";
    return;
  }
  const url = since ? `/api/orders?since=${encodeURIComponent(since)}` : "/api/orders";
  let res;
  try {
    res = await fetch(url, { headers: authHeaders() });
  } catch (err) {
    return;
  }
  if (handleUnauthorized(res)) return;
  if (!res.ok) return;
  const data = await res.json();
  const incoming = data.orders || [];
  if (since) {
    for (const order of incoming) {
      const index = cachedOrders.findIndex((o) => o.id === order.id);
      if (index >= 0) cachedOrders[index] = order;
      else cachedOrders.push(order);
    }
  } else {
    cachedOrders = incoming;
  }
  lastOrderSync = data.server_time || new Date().toISOString();
  renderBoard(cachedOrders);
  loadServiceRequests();
}

async function loadServiceRequests() {
  const box = document.getElementById("serviceRequests");
  if (!box) return;
  try {
    const res = await fetch("/api/service-requests?status=open", { headers: authHeaders() });
    if (!res.ok) return;
    const data = await res.json();
    const list = data.requests || [];
    box.replaceChildren();
    if (list.length === 0) return;
    const title = document.createElement("h3");
    title.textContent = t("sr_heading");
    box.append(title);
    for (const r of list) {
      const row = document.createElement("div");
      row.className = "order-item";
      row.textContent = `${r.table_number || ""} · ${r.kind}`;
      const btn = document.createElement("button");
      btn.className = "item-btn";
      btn.textContent = t("sr_done");
      btn.addEventListener("click", async () => {
        await fetch(`/api/service-requests/${r.id}`, {
          method: "PATCH",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ status: "done" }),
        });
        loadServiceRequests();
      });
      row.append(btn);
      box.append(row);
    }
  } catch (e) {
    /* ignore */
  }
}

// "Orders in progress": total quantity of each dish the kitchen is still
// working on, summed over every open (not yet delivered) ticket. Cancelled,
// ready and served lines are already done. Each chip shows the dish name and
// its total quantity, e.g. "حمص x 2".
function renderAllDay(orders) {
  const panel = document.getElementById("allDayPanel");
  if (!panel) return;
  const totals = new Map();
  for (const order of orders) {
    const _paidDone = order.payment_status === "paid" &&
      (order.items || []).filter((i) => i.status !== "cancelled").length > 0 &&
      (order.items || []).filter((i) => i.status !== "cancelled").every((i) => i.status === "served");
    // "Orders in progress" must not include orders that are already served or
    // ready to serve, even if some of their lines are still pending/preparing.
    if (order.status === "cancelled" || order.status === "ready" || order.status === "served" || _paidDone) continue;
    for (const it of order.items || []) {
      if (it.kds_visible === false) continue;
      if (selectedStation !== "all" && unitKey(it) !== selectedStation) continue;
      if (selectedCourse !== "all" && itemCourse(it) !== selectedCourse) continue;
      if (it.status !== "pending" && it.status !== "preparing") continue;
      const name = it.name || t("item_fallback");
      totals.set(name, (totals.get(name) || 0) + Number(it.quantity || 1));
    }
  }
  if (totals.size === 0) {
    panel.replaceChildren();
    panel.style.display = "none";
    return;
  }
  panel.style.display = "flex";
  const chips = [el("span", { className: "all-day-label", text: t("kds_allday") })];
  [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .forEach(([name, qty]) => {
      chips.push(
        el("span", { className: "all-day-chip" }, [
          el("span", { text: name }),
          el("strong", { text: `x ${Math.round(qty * 100) / 100}` }),
        ])
      );
    });
  panel.replaceChildren(...chips);
}

// ---- new-ticket sound -----------------------------------------------------
// The screen is often across the room. A short two-tone beep says a new ticket
// arrived without anyone watching the list. The browser only allows audio
// after a click, so the toggle button is also the first user gesture.
function kdsSoundEnabled() {
  return localStorage.getItem("rman-kds-sound") !== "off";
}

let kdsAudio = null;
function playKdsBeep() {
  if (!kdsSoundEnabled()) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!kdsAudio) kdsAudio = new Ctx();
    if (kdsAudio.state === "suspended") kdsAudio.resume();
    const start = kdsAudio.currentTime;
    [0, 0.28].forEach((offset) => {
      const osc = kdsAudio.createOscillator();
      const gain = kdsAudio.createGain();
      osc.type = "sine";
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, start + offset);
      gain.gain.exponentialRampToValueAtTime(1.0, start + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.22);
      osc.connect(gain).connect(kdsAudio.destination);
      osc.start(start + offset);
      osc.stop(start + offset + 0.25);
    });
  } catch (err) {
    /* audio is a nicety: never let it break the board */
  }
}

function renderBoard(allOrders) {
  // One button per unit that has a line on screen. Units the restaurant hid from
  // the KDS (the cashier's own items) get no button. Each button also carries
  // its open-line count, so a busy station is visible before opening it.
  const units = new Map();
  const unitOpen = new Map();
  let allOpen = 0;
  for (const order of allOrders) {
    const _paidDone = order.payment_status === "paid" &&
      (order.items || []).filter((i) => i.status !== "cancelled").length > 0 &&
      (order.items || []).filter((i) => i.status !== "cancelled").every((i) => i.status === "served");
    if (order.status === "cancelled" || _paidDone) continue;
    for (const it of order.items || []) {
      if (it.kds_visible === false) continue;
      if (!units.has(unitKey(it))) units.set(unitKey(it), unitLabel(it));
      if (it.status === "pending" || it.status === "preparing") {
        unitOpen.set(unitKey(it), (unitOpen.get(unitKey(it)) || 0) + 1);
        allOpen += 1;
      }
    }
  }
  if (selectedStation !== "all" && !units.has(selectedStation)) selectedStation = "all";
  const filter = document.getElementById("stationFilter");
  if (filter) {
    filter.replaceChildren();
    for (const [key, label] of [["all", t("all_stations")], ...units]) {
      const active = selectedStation === key;
      const button = el("button", {
        className: `station-btn${active ? " active" : ""}`,
      });
      button.append(el("span", { text: label }));
      const count = key === "all" ? allOpen : unitOpen.get(key) || 0;
      if (count > 0) button.append(el("span", { className: "station-count", text: String(count) }));
      button.addEventListener("click", () => setStation(key));
      filter.append(button);
    }
  }
  // The course bar hides itself until at least one line carries a course, so a
  // kitchen that never used courses sees the board it had before.
  const courses = new Map();
  for (const order of allOrders) {
    for (const it of order.items || []) {
      if (it.kds_visible === false) continue;
      const key = itemCourse(it);
      const sort = Number(it.course_sort || 0);
      courses.set(key, Math.min(courses.get(key) ?? Number.MAX_SAFE_INTEGER, sort));
    }
  }
  const hasCourses = [...courses.keys()].some((key) => key !== "");
  if (!hasCourses) selectedCourse = "all";
  else if (selectedCourse !== "all" && !courses.has(selectedCourse)) selectedCourse = "all";
  const courseFilter = document.getElementById("courseFilter");
  if (courseFilter) {
    courseFilter.replaceChildren();
    courseFilter.style.display = hasCourses ? "flex" : "none";
    if (hasCourses) {
      const keys = [...courses.keys()].sort(
        (a, b) => courses.get(a) - courses.get(b) || String(a).localeCompare(String(b))
      );
      for (const [key, label] of [["all", t("course_all")], ...keys.map((k) => [k, k || t("course_none")])]) {
        const active = selectedCourse === key;
        const button = el("button", { className: `station-btn${active ? " active" : ""}` });
        button.append(el("span", { text: label }));
        button.addEventListener("click", () => setCourse(key));
        courseFilter.append(button);
      }
    }
  }

  const orders = allOrders
    .filter((o) => {
      if (o.payment_status !== "paid") return true;
      const open = (o.items || []).filter((i) => i.status !== "cancelled");
      if (open.length === 0) return false;
      return !open.every((i) => i.status === "served");
    })
    .filter((o) => selectedStation === "all" || (o.items || []).some((i) => unitKey(i) === selectedStation))
    .filter((o) => selectedCourse === "all" || (o.items || []).some((i) => itemCourse(i) === selectedCourse));
  renderAllDay(orders);
  const container = document.getElementById("ordersList");

  container.replaceChildren();

  if (orders.length === 0) {
    const empty = el("div", { className: "no-orders", text: t("no_orders_now") });
    empty.setAttribute("data-i18n", "no_orders_now");
    container.append(empty);
    return;
  }

  // Group orders by status
  const groups = {};
  orders.forEach((o) => {
    if (!groups[o.status]) groups[o.status] = [];
    groups[o.status].push(o);
  });

  // Three columns matching the mockup: جديد / بيتحضر / جاهز للتقديم.
  // Each column is its own vertical container, so cards stack inside it and
  // there are no empty grid holes between columns of different heights.
  const statusOrder = ["pending", "confirmed", "preparing", "ready", "served", "paid"];
  const columnOf = (s) => (s === "pending" || s === "confirmed") ? 1 : (s === "preparing" ? 2 : 3);
  const columnTitle = (n) => t(n === 1 ? "kds_col_new" : n === 2 ? "kds_col_preparing" : "kds_col_ready");
  const columns = {};
  for (let n = 1; n <= 3; n++) {
    const col = el("div", { className: "kds-column", "data-column": String(n), style: "display:flex;flex-direction:column;gap:0.5rem;min-width:0" });
    col.append(el("h3", { className: "kds-column-title", "data-column": String(n), text: columnTitle(n), style: "margin:0.5rem 0 0.25rem;font-size:1rem;font-weight:700" }));
    columns[n] = col;
    container.append(col);
  }
  for (const status of statusOrder) {
    const group = groups[status];
    if (!group || group.length === 0) continue;
    const col = columnOf(status);

    const section = el("div", { className: "status-group", "data-status": status });
    section.append(
      el("h3", {
        text: statusLabel(status),
        style: `color:${statusColors[status] || "var(--text)"};margin:0.5rem 0`,
      })
    );

    for (const order of group) {
      const overdue = isOverdue(order);
      if (highlightedRecall && Date.now() >= highlightedRecall.until) highlightedRecall = null;
      const isRecalled = Boolean(highlightedRecall && highlightedRecall.id === order.id);
      const card = el("div", {
        className: `order-card ${status}${overdue ? " sla-overdue" : ""}${isRecalled ? " recalled" : ""}`,
        "data-order-id": order.id,
        style: isRecalled ? "box-shadow:0 0 0 2px var(--info,#4338ca)" : "",
      });

      const headerParts = [
        el("span", {
          className: "order-id",
          text: `${t("order_no", { id: order.order_number || String(order.id).slice(-4) })}${order.table_number ? " · " + t("tables_qr_table", { number: order.table_number }) : ""}`,
        }),
        el("span", { className: "order-status", text: statusLabel(status) }),
      ];
      if (isRecalled) {
        headerParts.push(el("span", { className: "recall-badge", text: recallBadgeText() }));
      }
      if (order.locked_by) {
        const lockedName = order.locked_by_name || order.locked_by;
        const lockedText = order.locked_by === currentUserId()
          ? t("kds_locked_by_you")
          : t("kds_locked_by", { name: lockedName });
        headerParts.push(el("span", { className: "lock-badge", text: lockedText }));
      }
      const ticketPrep = (order.items || []).reduce(
        (max, it) => Math.max(max, Number(it && it.prep_seconds ? it.prep_seconds : 0)),
        0
      );
      if (ticketPrep > 0) {
        headerParts.push(
          el("span", {
            className: "ticket-prep",
            text: t("ticket_prep_time", { min: Math.max(1, Math.round(ticketPrep / 60)) }),
            style: "font-size:0.75rem",
          })
        );
      }
      headerParts.push(
        el("span", {
          className: "order-age",
          text: orderAgeText(order, overdue),
        })
      );
      card.append(el("div", { className: "order-header", style: `background:${headerColor(status, overdue)};color:var(--accent-on,#fff)` }, headerParts));

      // A unit sees its own readiness: the bar can be done while the kitchen cooks.
      const unitSummary = selectedStation !== "all"
        ? (order.units || []).find((u) => (u.unit_id || `legacy:${u.station}`) === selectedStation)
        : null;
      if (unitSummary && unitSummary.total > 0) {
        const row = el("div", { className: "unit-progress" }, [
          el("span", {
            text: t("unit_progress", {
              ready: unitSummary.ready + unitSummary.served,
              total: unitSummary.total - unitSummary.cancelled,
            }),
          }),
        ]);
        if (unitSummary.open > 0 && order.status !== "cancelled" && order.payment_status !== "paid") {
          const allBtn = el("button", { type: "button", className: "item-btn", text: t("item_ready_all") });
          const ids = (order.items || [])
            .filter((i) => unitKey(i) === selectedStation && i.status !== "cancelled" && i.status !== "served")
            .map((i) => i.id);
          allBtn.addEventListener("click", () => markUnitReady(order.id, unitSummary.unit_id, ids, allBtn));
          row.append(allBtn);
        }
        card.append(row);
      }

      const items = el("div", { className: "order-items" });
      // A bar screen shows only the bar's lines of a mixed order, not the kitchen's.
      const orderItems = (order.items || []).filter(
        (i) =>
          (selectedStation === "all" || unitKey(i) === selectedStation) &&
          (selectedCourse === "all" || itemCourse(i) === selectedCourse)
      );
      const unitsInOrder = new Set((order.items || []).map(unitKey));
      if (orderItems.length === 0) {
        items.append(el("div", { className: "order-item" }, [el("span", { text: t("items_none") })]));
      } else {
        const lineEditable = order.status !== "cancelled" && order.payment_status !== "paid";
        for (const it of orderItems) {
          // The guest's own words: modifiers and the line note were on the
          // printed ticket but missing from this screen.
          const nameBox = el("span", { className: "order-item-name" }, [
            el("span", { text: it.name || t("item_fallback") }),
          ]);
          if (it.status === "cancelled") {
            nameBox.append(el("span", { className: "item-badge cancelled", text: t("item_cancelled_badge") }));
          }
          const mods = Array.isArray(it.modifiers) ? it.modifiers : [];
          if (mods.length) nameBox.append(el("span", { className: "item-mods", text: mods.join(" · ") }));
          if (it.notes) nameBox.append(el("span", { className: "item-note", text: it.notes }));
          const line = el("div", { className: `order-item${it.status === "cancelled" ? " item-cancelled" : ""}` }, [
            el("span", { className: "order-item-qty", text: t("item_unit", { qty: it.quantity || 1 }) }),
            nameBox,
            // On the "all" view of a mixed order, say which unit each line is for.
            ...(selectedStation === "all" && unitsInOrder.size > 1
              ? [el("span", { className: "unit-tag", text: unitLabel(it) })]
              : []),
            el("span", { className: `item-chip ${it.status || "pending"}`, text: itemStatusLabel(it.status || "pending") }),
            ...(prepEstimates.has(it.menu_item_id) && (it.status === "pending" || it.status === "preparing")
              ? [
                  el("span", {
                    style: "font-size:0.75rem;color:var(--muted)",
                    text: t("prep_estimate", { min: prepEstimates.get(it.menu_item_id) }),
                  }),
                ]
              : []),
          ]);
          // A line owns its own readiness; cancelled and served lines are final.
          if (lineEditable && it.status !== "cancelled" && it.status !== "served") {
            const next = ITEM_NEXT[it.status || "pending"];
            if (next) {
              const btn = el("button", { type: "button", className: "item-btn", text: t(next.labelKey) });
              btn.addEventListener("click", () => setItemStatus(order.id, it.id, next.status, btn));
              line.append(btn);
            }
            const cancelBtn = el("button", { type: "button", className: "item-btn danger", text: t("item_cancel") });
            cancelBtn.addEventListener("click", () => openCancelItemDialog(order, it));
            line.append(cancelBtn);
          }
          items.append(line);
        }
      }
      card.append(items);

      const next = NEXT_STATUS[status];
      const lockedByOther = Boolean(order.locked_by && order.locked_by !== currentUserId());
      // The next-step button sits alone at the bottom of the card (mockup), as
      // a direct child so the kitchen journey finds it in one click.
      if (next) {
        const nextBtn = el("button", {
          type: "button",
          className: "order-footer-btn primary",
          text: t(next.labelKey),
        });
        if (lockedByOther) nextBtn.disabled = true;
        nextBtn.addEventListener("click", () => setOrderStatus(order.id, next.status, "kds", { button: nextBtn }));
        card.append(nextBtn);
      }
      const footer = el("div", { className: "order-footer" });

      // A paid or partly paid ticket cannot go back to the kitchen.
      const unpaid = !order.payment_status || order.payment_status === "unpaid";
      if ((status === "ready" || status === "served") && unpaid) {
        const recallBtn = el("button", {
          type: "button",
          className: "order-footer-btn danger",
          text: t("recall"),
        });
        if (lockedByOther) recallBtn.disabled = true;
        recallBtn.addEventListener("click", () => openRecallDialog(order));
        footer.append(recallBtn);
      }

      if (status !== "paid" && status !== "cancelled") {
        const lockBtn = el("button", {
          type: "button",
          className: "order-footer-btn",
          text: order.locked_by === currentUserId() ? t("kds_unlock") : t("kds_lock"),
        });
        if (lockedByOther) lockBtn.disabled = true;
        lockBtn.addEventListener("click", () => {
          if (order.locked_by === currentUserId()) unlockTicket(order.id);
          else lockTicket(order.id);
        });
        footer.append(lockBtn);
      }
      if (footer.childNodes.length) card.append(footer);

      section.append(card);
      if (isRecalled && highlightedRecall && !highlightedRecall.scrolled) {
        highlightedRecall.scrolled = true;
        if (typeof card.scrollIntoView === "function") card.scrollIntoView({ block: "nearest" });
      }
    }

    columns[col].append(section);
  }
}

// Initial load
loadOrders();

// The header refresh button lost its inline onclick with the CSP fix, so it is
// wired here like every other control on the page.
const refreshBtn = document.getElementById("refreshBtn");
if (refreshBtn) refreshBtn.addEventListener("click", () => loadOrders());

// Sound on/off stays on this screen until someone changes it again.
const soundBtn = document.getElementById("soundToggle");
function renderSoundToggle() {
  if (!soundBtn) return;
  const on = kdsSoundEnabled();
  soundBtn.textContent = on ? "🔔" : "🔕";
  soundBtn.setAttribute("aria-pressed", on ? "true" : "false");
  soundBtn.setAttribute("title", t(on ? "kds_sound_on" : "kds_sound_off"));
}
if (soundBtn) {
  soundBtn.addEventListener("click", () => {
    localStorage.setItem("rman-kds-sound", kdsSoundEnabled() ? "off" : "on");
    renderSoundToggle();
    if (kdsSoundEnabled()) playKdsBeep();
  });
}
renderSoundToggle();

// Targeted updates: patch one ticket from a WebSocket payload instead of
// reloading every ticket.
function findTicketCard(orderId) {
  if (!orderId) return null;
  const escaped = (window.CSS && CSS.escape) ? CSS.escape(String(orderId)) : String(orderId).replace(/"/g, '\\"');
  return document.querySelector(`.order-card[data-order-id="${escaped}"]`);
}

function updateCachedOrder(orderId, patch) {
  const order = cachedOrders.find((o) => o.id === orderId);
  if (order) Object.assign(order, patch);
  return order;
}

function ensureStatusSection(status) {
  let section = document.querySelector(`.status-group[data-status="${status}"]`);
  if (section) return section;
  const container = document.getElementById("ordersList");
  if (!container) return null;
  const col = (status === "pending" || status === "confirmed") ? 1 : (status === "preparing" ? 2 : 3);
  section = el("div", { className: "status-group", "data-status": status, style: `margin-bottom:1rem;grid-column:${col}` });
  section.append(el("h3", { text: statusLabel(status), style: `color:${statusColors[status] || "var(--text)"};margin:0.5rem 0` }));
  let inserted = false;
  for (const s of STATUS_ORDER) {
    if (s === status) continue;
    const next = document.querySelector(`.status-group[data-status="${s}"]`);
    if (next) {
      container.insertBefore(section, next);
      inserted = true;
      break;
    }
  }
  if (!inserted) container.append(section);
  const empty = container.querySelector(".no-orders");
  if (empty) empty.remove();
  return section;
}

function refreshTicketActions(card, order) {
  card.querySelectorAll("button").forEach((btn) => btn.remove());
  card.querySelectorAll(".order-footer").forEach((n) => n.remove());
  const status = order.status;
  const next = NEXT_STATUS[status];
  const lockedByOther = Boolean(order.locked_by && order.locked_by !== currentUserId());
  if (next) {
    const nextBtn = el("button", {
      type: "button",
      className: "order-footer-btn primary",
      text: t(next.labelKey),
    });
    if (lockedByOther) nextBtn.disabled = true;
    nextBtn.addEventListener("click", () => setOrderStatus(order.id, next.status, "kds", { button: nextBtn }));
    card.append(nextBtn);
  }
  const footer = el("div", { className: "order-footer" });
  const unpaid = !order.payment_status || order.payment_status === "unpaid";
  if ((status === "ready" || status === "served") && unpaid) {
    const recallBtn = el("button", {
      type: "button",
      className: "order-footer-btn danger",
      text: t("recall"),
    });
    if (lockedByOther) recallBtn.disabled = true;
    recallBtn.addEventListener("click", () => openRecallDialog(order));
    footer.append(recallBtn);
  }
  if (status !== "paid" && status !== "cancelled") {
    const lockBtn = el("button", {
      type: "button",
      className: "order-footer-btn",
      text: order.locked_by === currentUserId() ? t("kds_unlock") : t("kds_lock"),
    });
    if (lockedByOther) lockBtn.disabled = true;
    lockBtn.addEventListener("click", () => {
      if (order.locked_by === currentUserId()) unlockTicket(order.id);
      else lockTicket(order.id);
    });
    footer.append(lockBtn);
  }
  if (footer.childNodes.length) card.append(footer);
}

function applyStatusToTicket(card, order, newStatus, isRecalled) {
  const overdue = isOverdue(order);
  card.className = `order-card ${newStatus}${overdue ? " sla-overdue" : ""}${isRecalled ? " recalled" : ""}`;
  card.style.boxShadow = isRecalled ? "0 0 0 2px var(--info,#4338ca)" : "";
  const statusEl = card.querySelector(".order-status");
  if (statusEl) statusEl.textContent = statusLabel(newStatus);
  const ageEl = card.querySelector(".order-age");
  if (ageEl) {
    ageEl.textContent = orderAgeText(order, overdue);
  }
  const header = card.querySelector(".order-header");
  if (header) {
    header.style.background = headerColor(newStatus, overdue);
    let badge = header.querySelector(".recall-badge");
    if (isRecalled && !badge) {
      badge = el("span", { className: "recall-badge", text: recallBadgeText() });
      header.append(badge);
    }
    if (isRecalled && badge) badge.textContent = recallBadgeText();
    if (!isRecalled && badge) badge.remove();
  }
  refreshTicketActions(card, order);
  const target = ensureStatusSection(newStatus);
  if (target && card.parentElement !== target) target.append(card);
  document.querySelectorAll(".status-group").forEach((section) => {
    if (!section.querySelector(".order-card")) section.remove();
  });
}

function applyPaymentToTicket(card, order) {
  refreshTicketActions(card, order);
}

function updateTicketFromMessage(message) {
  const orderId = message && message.orderId;
  if (!orderId) return false;
  if (message.type === "order:new") return false;
  const order = updateCachedOrder(orderId, {});
  if (!order) return false;
  if (message.type === "order:payment") {
    if (message.payment_status) order.payment_status = message.payment_status;
    const card = findTicketCard(orderId);
    if (card) applyPaymentToTicket(card, order);
    return true;
  }
  const newStatus = message.status || order.status;
  const isRecalled = message.type === "order:recalled";
  if (newStatus && newStatus !== order.status && order.version) order.version += 1;
  if (isRecalled) {
    highlightedRecall = {
      id: orderId,
      until: Date.now() + RECALL_HIGHLIGHT_MS,
      scrolled: false,
    };
  }
  let changed = false;
  if (newStatus && newStatus !== order.status) {
    order.status = newStatus;
    changed = true;
  }
  // Re-render the whole board so cards keep their stable server order instead
  // of jumping to the end of a status group.
  if (changed || isRecalled) renderBoard(cachedOrders);
  if (isRecalled) {
    const card = findTicketCard(orderId);
    if (card && typeof card.scrollIntoView === "function") card.scrollIntoView({ block: "nearest" });
    if (highlightedRecall) highlightedRecall.scrolled = true;
  }
  return true;
}

// Live updates over WebSocket (server pushes on order changes).
function connectWs() {
  const token = localStorage.getItem("access_token");
  if (!token) {
    window.location.href = "/login.html";
    return;
  }
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  // The token travels as a subprotocol, not in the URL (URLs end up in logs
  // and history). JWT characters are valid in a protocol token.
  const socket = new WebSocket(`${proto}//${location.host}/ws`, ["rman.v1", `bearer.${token}`]);
  socket.onopen = () => {
    if (lastOrderSync) loadOrders(lastOrderSync);
    else loadOrders();
    flushOfflineQueue();
  };
  socket.onmessage = (event) => {
    let message = {};
    try {
      message = JSON.parse(event.data);
    } catch (_) {
      /* not JSON: treat as a generic change */
    }
    if (message.type === "print:job_failed") {
      refreshPrintHealth();
      return;
    }
    let handled = false;
    if (message.type === "order:recalled" && message.orderId) {
      handled = updateTicketFromMessage(message);
    } else if (message.type === "order:status" || message.type === "order:confirmed") {
      handled = updateTicketFromMessage(message);
    } else if (message.type === "order:payment") {
      handled = updateTicketFromMessage(message);
    } else if (message.type === "order:new") {
      // A new ticket: sound first, then let the reload draw it.
      playKdsBeep();
      handled = false;
    } else if (message.type === "service:request") {
      loadServiceRequests();
      handled = true;
    }
    if (!handled) scheduleReload();
  };
  socket.onclose = (e) => {
    if (e.code === 4401) {
      localStorage.removeItem("access_token");
      window.location.href = "/login.html";
      return;
    }
    setTimeout(connectWs, 3000);
  };
}
connectWs();

// Printer health: a ticket that never left the queue must be visible on the
// line, not only in the database.
let dismissedPrintSignature = null;

async function refreshPrintHealth() {
  try {
    const res = await fetch("/api/print/health", { headers: authHeaders() });
    if (!res.ok) return;
    const health = await res.json();
    let box = document.getElementById("printWarning");
    if (!health.needs_attention) {
      if (box) box.remove();
      dismissedPrintSignature = null;
      return;
    }
    // Respect a manual dismiss until the failure count changes.
    const signature = `${health.failed}|${health.oldest_queued_age_s > 120 ? 1 : 0}`;
    if (dismissedPrintSignature === signature) {
      if (box) box.style.display = "none";
      return;
    }
    if (!box) {
      box = document.createElement("div");
      box.id = "printWarning";
      box.style.cssText =
        "position:fixed;right:16px;bottom:16px;max-width:360px;z-index:9999;" +
        "background:#b91c1c;color:#fff;padding:10px 12px;border-radius:8px;" +
        "font:600 13px system-ui,sans-serif;box-shadow:0 4px 12px rgba(0,0,0,.25)";
      document.body.appendChild(box);
    }
    box.style.display = "";
    box.innerHTML =
      `<div style="display:flex;align-items:center;gap:8px;justify-content:space-between">` +
      `<span>${escapeHtml(t("print_alert_kds", { failed: health.failed }))}</span>` +
      `<span style="display:flex;gap:6px">` +
      `<button id="printWarnDetails" style="background:#fff;color:#b91c1c;border:0;border-radius:4px;padding:2px 8px;cursor:pointer;font:600 12px system-ui,sans-serif">${escapeHtml(t("print_warn_details"))}</button>` +
      `<button id="printWarnClose" style="background:transparent;color:#fff;border:0;cursor:pointer;font:700 16px system-ui,sans-serif;line-height:1">×</button>` +
      `</span></div>` +
      `<div id="printWarnDetailBox" style="display:none;margin-top:8px;font-size:12px;max-height:180px;overflow:auto;background:rgba(0,0,0,.15);padding:6px;border-radius:4px"></div>`;

    box.querySelector("#printWarnClose").addEventListener("click", () => {
      dismissedPrintSignature = signature;
      box.style.display = "none";
    });
    box.querySelector("#printWarnDetails").addEventListener("click", async () => {
      const detail = box.querySelector("#printWarnDetailBox");
      if (detail.style.display === "block") {
        detail.style.display = "none";
        return;
      }
      detail.style.display = "block";
      detail.textContent = t("loading");
      try {
        const r = await fetch("/api/print/recovery", { headers: authHeaders() });
        const data = await r.json();
        const jobs = [...(data.failed || []), ...(data.stuck || [])];
        if (!jobs.length) {
          detail.textContent = t("print_rec_none");
          return;
        }
        detail.innerHTML = jobs
          .map(
            (j) =>
              `<div style="margin-bottom:6px">` +
              `<strong>${escapeHtml(String(j.id).slice(0, 8))}</strong> ${escapeHtml(j.type || "")} / ${escapeHtml(j.station || "")}` +
              `<br><span style="opacity:.9">${escapeHtml(j.last_error || "—")}</span>` +
              `</div>`
          )
          .join("");
      } catch (e) {
        detail.textContent = t("print_warn_load_failed");
      }
    });
  } catch (err) {
    /* offline: the order list already shows its own state */
  }
}
setInterval(refreshPrintHealth, 30000);
refreshPrintHealth();

// Slow fallback poll in case the socket drops.
setInterval(loadOrders, 60000);
// The average changes slowly; a new dish is picked up within ten minutes.
loadPrepEstimates();
setInterval(loadPrepEstimates, 600000);
window.addEventListener("online", () => {
  flushOfflineQueue();
  renderKdsSyncChip();
});
window.addEventListener("offline", renderKdsSyncChip);
if (typeof navigator !== "undefined" && navigator.onLine) flushOfflineQueue();
renderKdsSyncChip();
setInterval(renderKdsSyncChip, 15000);

// Backfill after a tab becomes visible again or the socket reconnects.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") loadOrders();
});

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    loadOrders();
    refreshPrintHealth();
  });
}