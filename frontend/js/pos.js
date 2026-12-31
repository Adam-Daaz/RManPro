"use strict";

let currentTable = null;
let currentBranch = null;
// dine_in needs a table; takeaway and delivery do not.
let orderType = "dine_in";
let orderItems = [];
// Order id of the most recent completed sale, kept so the A4 print button
// can issue and print its invoice after the till has been reset.
let lastPaidOrderId = null;
// An order created by a checkout that failed at the payment step. Retrying
// reuses it instead of creating a second (stray, unpaid) order.
let pendingOrderId = null;
let pendingDiscountApplied = false;
// An unpaid order opened from its table: its lines and totals come from the
// server, so they are shown as-is and cannot be edited at the till.
let loadedOrder = null;

// What the automatic promotions would take off this cart, priced by the server
// before the order exists, so the cashier sees the final total up front.
let promoPreview = 0;
let promoPreviewKey = "";
let promoPreviewTimer = null;
// Items the cashier adds on top of a loaded order. They are sent to the server
// before payment, so the stored totals stay correct.
let newItems = [];
// The menu currently on screen, whether it came from the sync cache or from
// /api/menu. Kept so a live availability push can update it without clearing
// the till when the cache is empty.
let displayedMenuCategories = null;
// The course the cashier chose ("all" or the course text). A course is only a
// label the manager puts on items, so the filter is built from what is loaded.
let selectedCourse = "all";
let selectedCategory = "all";
let currentTableNumber = null;

function currentRestaurantId() {
  try {
    const user = JSON.parse(localStorage.getItem("user") || "null");
    return (user && user.restaurant_id) ? String(user.restaurant_id) : null;
  } catch (e) {
    return null;
  }
}
function branchStorageKey() {
  const rid = currentRestaurantId();
  return rid ? `rman-branch:${rid}` : "rman-branch";
}
const offlineQueue = new OfflineQueue({ restaurantId: currentRestaurantId() });

// The queue is invisible unless the page says otherwise: a cashier must know
// when a sale is still on the device and when one was rejected.
function renderSyncChip() {
  const chip = document.getElementById("syncChip");
  if (!chip) return;
  const pending = offlineQueue.getPending().length;
  const failed = offlineQueue.getFailed().length;
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;

  if (!pending && !failed && !offline) {
    chip.hidden = true;
    chip.textContent = "";
    chip.classList.remove("error");
    return;
  }

  const parts = [];
  if (offline) parts.push(t("sync_chip_offline"));
  if (pending) parts.push(t("sync_chip_pending", { count: pending }));
  if (failed) parts.push(t("sync_chip_failed", { count: failed }));

  chip.hidden = false;
  chip.textContent = parts.join(" · ");
  chip.classList.toggle("error", failed > 0 || offline);
  renderFailedSales(offlineQueue.getFailed());
}

// Run a sync and tell the cashier the result, instead of syncing silently.
function runOfflineSync() {
  offlineQueue.sync().then((res) => {
    if (res && (res.synced || res.failed)) {
      const msg = t("sync_summary", { synced: res.synced || 0, failed: res.failed || 0 });
      if (window.RManUI && typeof window.RManUI.toast === "function") {
        window.RManUI.toast(msg, (res.failed || 0) > 0 ? "warning" : "success");
      }
    }
    renderSyncChip();
  }, renderSyncChip);
}

// The chip only counts the rejected sales. This list lets the cashier see the
// reason and clear each one, so the queue cannot sit full for days.
function renderFailedSales(failed) {
  const panel = document.getElementById("syncPanel");
  const list = document.getElementById("syncFailedList");
  if (!panel || !list) return;

  list.innerHTML = "";
  panel.hidden = failed.length === 0;
  failed.forEach((entry) => {
    const li = document.createElement("li");

    const info = document.createElement("span");
    const total = entry.payload && entry.payload.grandTotal;
    info.textContent = (entry.timestamp || "").slice(0, 16).replace("T", " ") +
      (total !== undefined ? " · " + Number(total).toFixed(2) : "");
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
      runOfflineSync();
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn-danger";
    remove.textContent = t("sync_remove");
    remove.addEventListener("click", () => {
      if (!confirm(t("sync_remove_confirm"))) return;
      offlineQueue.removeFailed(entry.id);
      renderSyncChip();
    });
    actions.append(retry, remove);

    li.append(info, actions);
    list.appendChild(li);
  });
}

// Conflict resolution UI: when a sync batch is rejected by the server, show a
// modal that lets the cashier pick keep-local (retry) or keep-server (discard)
// for each conflicted sale.
function showConflictResolution(conflicts) {
  const modal = document.getElementById("conflictModal");
  const list = document.getElementById("conflictList");
  if (!modal || !list) return;
  list.innerHTML = "";
  (conflicts || []).forEach((c) => {
    const entry = c.entry;
    const result = c.result || {};
    const li = document.createElement("li");
    const info = document.createElement("span");
    const total = entry && entry.payload && entry.payload.grandTotal;
    info.textContent = (entry && entry.timestamp ? entry.timestamp : "").slice(0, 16).replace("T", " ") +
      (total !== undefined ? " · " + Number(total).toFixed(2) : "");
    const reason = document.createElement("span");
    reason.className = "reason";
    reason.textContent = result.message || result.error || "";
    info.appendChild(reason);

    const actions = document.createElement("span");
    const keepLocal = document.createElement("button");
    keepLocal.type = "button";
    keepLocal.className = "btn-secondary";
    keepLocal.textContent = t("sync_conflict_keep_local");
    keepLocal.addEventListener("click", () => {
      if (offlineQueue.retryFailed(entry.id)) {
        runOfflineSync();
      }
      li.remove();
      if (!list.children.length) modal.hidden = true;
    });
    const keepServer = document.createElement("button");
    keepServer.type = "button";
    keepServer.className = "btn-danger";
    keepServer.textContent = t("sync_conflict_keep_server");
    keepServer.addEventListener("click", () => {
      if (!confirm(t("sync_remove_confirm"))) return;
      offlineQueue.removeFailed(entry.id);
      renderSyncChip();
      li.remove();
      if (!list.children.length) modal.hidden = true;
    });
    actions.append(keepLocal, keepServer);
    li.append(info, actions);
    list.appendChild(li);
  });
  modal.hidden = false;
}

// Register the worker with the app version in its URL. Each deploy gets a new
// cache; when a new worker is waiting, tell the cashier and reload on request.
if ("serviceWorker" in navigator) {
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  });
  const registerWorker = (version) =>
    navigator.serviceWorker
      .register("/sw.js?v=" + encodeURIComponent(version || "dev"))
      .then((reg) => {
        const offerUpdate = (worker) => {
          const speak = () => {
            if (!window.RManUI || !RManUI.toast) return;
            RManUI.toast(t("update_available"), "info", {
              label: t("update_reload"),
              onClick: () => worker.postMessage({ type: "SKIP_WAITING" }),
            });
          };
          if (worker.state === "installed" && navigator.serviceWorker.controller) speak();
          else worker.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) speak();
          });
        };
        if (reg.waiting) offerUpdate(reg.waiting);
        reg.addEventListener("updatefound", () => {
          if (reg.installing) offerUpdate(reg.installing);
        });
        return reg;
      })
      .catch(() => {});
  fetch("/api/version")
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => registerWorker(data && data.version))
    .catch(() => registerWorker("dev"));
}

document.addEventListener("DOMContentLoaded", () => {
  const closeBtn = document.getElementById("conflictClose");
  if (closeBtn) {
    closeBtn.addEventListener("click", () => {
      const modal = document.getElementById("conflictModal");
      if (modal) modal.hidden = true;
    });
  }
});

window.setInterval(renderSyncChip, 15000);
window.addEventListener("online", renderSyncChip);
window.addEventListener("offline", renderSyncChip);
// Number of active branches loaded for this restaurant; used to decide whether
// the cashier must pick one before taking payment.
let branchCount = 0;

// VAT settings of the signed-in restaurant, mirrored from the server so the
// till's running total matches the order the server will create.
let taxConfig = { mode: "inclusive", rate: 0.15 };

function roundMoney(value) {
  const n = Number(value) || 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function applyTaxConfig(user) {
  const restaurant = user && user.restaurant;
  if (restaurant && restaurant.tax_mode) {
    taxConfig = { mode: restaurant.tax_mode, rate: Number(restaurant.tax_rate) || 0 };
  }
}

// Same rule as backend/src/services/tax.js: inclusive prices already contain
// VAT, exclusive ones get it added, rounded per line.
function lineTaxFor(gross) {
  const amount = roundMoney(gross);
  if (taxConfig.mode === "exclusive") {
    return { net: amount, tax: roundMoney(amount * taxConfig.rate) };
  }
  const net = taxConfig.rate > 0 ? roundMoney(amount / (1 + taxConfig.rate)) : amount;
  return { net, tax: roundMoney(amount - net) };
}

function storedUser() {
  try {
    return JSON.parse(localStorage.getItem("user") || "null");
  } catch (err) {
    return null;
  }
}

// Every /api call needs the bearer token stored by login.js.
function authHeaders(extra = {}) {
  const token = localStorage.getItem("access_token");
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

function showStatus(message, type = "error") {
  const el = document.getElementById("posStatus");
  if (el) {
    el.textContent = message;
    el.className = type === "success" ? "alert alert-success" : "alert alert-error";
    el.style.display = "block";
  }
  // Also show it as a short message, so the cashier sees it at the till
  // without looking away from the total or the payment fields.
  if (window.RManUI) window.RManUI.toast(message, type === "success" ? "success" : "error");
}

function clearStatus() {
  const el = document.getElementById("posStatus");
  if (!el) return;
  el.style.display = "none";
  el.textContent = "";
}

function hideReceiptActions() {
  const el = document.getElementById("receiptActions");
  if (el) el.style.display = "none";
}

async function parseError(res) {
  try {
    const data = await res.json();
    return data?.error?.message || data?.message || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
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

// Load tables
async function loadTables(options = {}) {
  // The timer refresh is silent: a dropped network must not paint the till
  // with an error every few seconds while the cashier is serving.
  const quiet = options.silent === true;
  let res;
  try {
    res = await fetch("/api/tables", { headers: authHeaders() });
  } catch (err) {
    if (!quiet) showStatus(t("pos_load_tables_fail", { error: err.message }));
    return;
  }
  if (handleUnauthorized(res)) return;
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get("Retry-After")) || 30;
    if (!quiet) showStatus(t("pos_rate_limited", { seconds: retryAfter }));
    setTimeout(() => loadTables({ silent: true }), retryAfter * 1000);
    return;
  }
  if (!res.ok) {
    if (!quiet) showStatus(t("pos_load_tables_fail", { error: await parseError(res) }));
    return;
  }
  const data = await res.json();
  const tables = Array.isArray(data) ? data : (data?.tables || []);
  const container = document.getElementById("tableList");
  container.innerHTML = "";
  // `table`, not `t`: the iterator used to shadow the translation helper, so
  // every render threw "t is not a function" and the till showed no tables.
  tables.forEach((table) => {
    const btn = document.createElement("button");
    btn.className = `table-btn ${table.status}`;
    btn.dataset.tableId = table.id;
    // Keep the cashier on the same table after a reload (a sent order or a
    // payment both refresh this list).
    if (table.id === currentTable) btn.classList.add("selected");
    const statusLabel = table.status === "free" ? t("pos_table_free") : t("pos_table_occupied");
    btn.textContent = t("table_option", { number: table.table_number, capacity: table.capacity });
    const meta = document.createElement("span");
    meta.className = "table-meta";
    meta.textContent = statusLabel;
    btn.appendChild(meta);
    // The server marks a table late when its oldest open bill passed the
    // attention limit; the till only shows it.
    if (table.is_late) {
      btn.classList.add("late", "is-late", "table-late");
      if (table.attention_minutes && table.open_minutes >= table.attention_minutes * 2) {
        btn.classList.add("late-danger");
      }
      const badge = document.createElement("span");
      badge.className = "table-late";
      badge.textContent = t("table_late_badge", { minutes: table.open_minutes });
      btn.appendChild(badge);
      btn.title = t("table_late_title", {
        minutes: table.open_minutes,
        limit: table.attention_minutes,
      });
    }
    btn.addEventListener("click", () => selectTable(table, btn));
    container.appendChild(btn);
  });
  if (tables.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.style.fontSize = "0.85rem";
    empty.textContent = t("tables_empty");
    container.appendChild(empty);
  }
}

// Load the active branches of the signed-in user's restaurant. Every staff
// role may read this list; the manager-only actions stay in the dashboard.
async function loadBranches() {
  const select = document.getElementById("branchSelect");
  const section = document.getElementById("branchSection");
  if (!select) return;
  let res;
  try {
    res = await fetch("/api/branches", { headers: authHeaders() });
  } catch (err) {
    if (section) section.style.display = "none";
    return;
  }
  if (handleUnauthorized(res)) return;
  if (!res.ok) {
    if (section) section.style.display = "none";
    return;
  }
  const data = await res.json();
  const branches = Array.isArray(data.branches) ? data.branches : [];
  const active = branches.filter((b) => b.is_active !== false);
  branchCount = active.length;
  select.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = t("branch_select");
  select.appendChild(placeholder);
  active.forEach((b) => {
    const opt = document.createElement("option");
    opt.value = b.id;
    opt.textContent = b.name;
    select.appendChild(opt);
  });

  // Prefer the branch the cashier picked on this device, then the branch the
  // staff record is assigned to, and finally the only branch when there is
  // exactly one — a cashier should not have to guess.
  let preferred = null;
  try {
    preferred = localStorage.getItem(branchStorageKey()) || null;
  } catch (e) {
    preferred = null;
  }
  applyTaxConfig(storedUser());
  if (!preferred) {
    let user = storedUser();
    if (!user || user.branch_id === undefined) {
      try {
        const meRes = await fetch("/api/auth/me", { headers: authHeaders() });
        if (meRes.ok) {
          const me = await meRes.json();
          if (me && me.user) {
            user = me.user;
            applyTaxConfig(user);
            localStorage.setItem("user", JSON.stringify(user));
          }
        }
      } catch (e) {
        /* the selector still works without an assigned branch */
      }
    }
    if (user && user.branch_id) preferred = user.branch_id;
  }
  if (preferred && active.some((b) => b.id === preferred)) {
    select.value = preferred;
  } else {
    const def = active.find((b) => b.is_default);
    if (def) {
      select.value = def.id;
    } else if (active.length === 1) {
      select.value = active[0].id;
    }
  }
  if (select.value && placeholder.parentNode) placeholder.parentNode.removeChild(placeholder);
  currentBranch = select.value || null;

  const hint = document.getElementById("branchHint");
  if (hint) {
    hint.textContent = t("branch_none");
    hint.style.display = active.length === 0 ? "block" : "none";
  }
  if (section) section.style.display = "block";
}

if (document.getElementById("branchSelect")) {
  document.getElementById("branchSelect").addEventListener("change", (e) => {
    const next = e.target.value || null;
    if (orderItems.length > 0 && next !== currentBranch) {
      if (!confirm(t("branch_switch_warn"))) {
        e.target.value = currentBranch || "";
        return;
      }
      // The items on screen belong to the old branch; start the sale over.
      resetOrderUI();
      loadMenu().catch(() => {});
    }
    currentBranch = next;
    try { localStorage.setItem(branchStorageKey(), currentBranch || ""); } catch (err) { /* ignore */ }
  });
}

// A delivery order needs an address; a dine-in order needs a table.
function orderTargetReady() {
  if (orderType === "dine_in") return Boolean(currentTable);
  if (orderType === "delivery") {
    const address = document.getElementById("deliveryAddress");
    return Boolean(address && address.value.trim());
  }
  return true;
}

function updateOrderTypeUI() {
  document.querySelectorAll("[data-order-type]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.orderType === orderType);
  });
  const tables = document.getElementById("tablesSection");
  const unpaid = document.getElementById("unpaidSection");
  const addressField = document.getElementById("deliveryAddressField");
  const menu = document.getElementById("menuSection");
  const selectedBar = document.getElementById("selectedTableBar");
  const selectedLabel = document.getElementById("selectedTableLabel");

  if (tables) tables.style.display = orderType === "dine_in" ? "" : "none";
  if (unpaid) unpaid.style.display = orderType === "dine_in" ? "none" : "";
  if (addressField) addressField.style.display = orderType === "delivery" ? "" : "none";

  if (orderType !== "dine_in") {
    // No table to pick: the menu opens straight away.
    if (tables) tables.style.display = "none";
    if (menu) menu.style.display = "block";
    if (selectedBar) selectedBar.hidden = true;
    loadMenu();
    loadUnpaid();
  } else if (!currentTable) {
    if (tables) tables.style.display = "";
    if (menu) menu.style.display = "none";
    if (selectedBar) selectedBar.hidden = true;
  } else {
    if (tables) tables.style.display = "none";
    if (menu) menu.style.display = "block";
    if (selectedBar) selectedBar.hidden = false;
    if (selectedLabel) selectedLabel.textContent = t("pos_selected_table", { number: currentTableNumber });
  }
  renderOrder();
}

// Orders already with the kitchen that still need payment. Without this list a
// takeaway or delivery ticket has no table to bring it back to the till.
async function loadUnpaid() {
  const box = document.getElementById("unpaidList");
  if (!box) return;
  if (orderType === "dine_in") return;
  let orders = [];
  try {
    const res = await fetch("/api/orders?unpaid=1&order_type=takeaway,delivery&limit=20", {
      headers: authHeaders(),
    });
    if (handleUnauthorized(res)) return;
    if (res.ok) {
      const data = await res.json();
      orders = data.orders || [];
    }
  } catch (err) {
    orders = [];
  }
  box.innerHTML = "";
  orders.forEach((order) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "table-btn unpaid-chip";
    if (order.id === pendingOrderId) btn.classList.add("selected");
    const no = document.createElement("span");
    no.className = "unpaid-no";
    // An older server build has no order_number: show the last digits instead
    // of an empty label.
    no.textContent = order.order_number
      ? `#${order.order_number}`
      : `#${String(order.id).slice(-4)}`;
    const meta = document.createElement("span");
    meta.className = "unpaid-meta";
    const typeLabel =
      order.order_type === "delivery"
        ? t("pos_type_delivery")
        : order.order_type === "takeaway"
          ? t("pos_type_takeaway")
          : "";
    const total = Number(order.grand_total).toFixed(2);
    meta.textContent = typeLabel ? `${typeLabel} · ${total}` : total;
    btn.append(no, meta);
    btn.addEventListener("click", () => openUnpaidOrder(order));
    box.appendChild(btn);
  });
  if (orders.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.style.fontSize = "0.85rem";
    empty.textContent = t("pos_unpaid_empty");
    box.appendChild(empty);
  }
}

// Put an unpaid order back on the till. Only payment is left, so the lines are
// shown but adding more is refused until a new order starts.
function openUnpaidOrder(order) {
  clearStatus();
  orderType = order.order_type || orderType;
  currentTable = null;
  currentTableNumber = null;
  loadedOrder = null;
  newItems = [];
  pendingOrderId = order.id;
  pendingDiscountApplied = false;
  resetPromotionPreview();
  orderItems = (order.items || []).map((item) => ({
    id: item.id,
    name: item.name,
    quantity: Number(item.quantity),
    price: Number(item.unit_price),
  }));
  updateOrderTypeUI();
  document.getElementById("menuSection").style.display = "block";
  document.getElementById("orderSection").style.display = "block";
  const _selectedBar = document.getElementById("selectedTableBar");
  if (_selectedBar) _selectedBar.hidden = true;
  const tag = document.getElementById("orderTag");
  if (tag) tag.hidden = false;
  renderOrder();
  loadUnpaid();
  showStatus(
    t("pos_unpaid_loaded", { total: Number(order.grand_total).toFixed(2) }),
    "success"
  );
}

function startNewOrder() {
  resetOrderUI();
  clearStatus();
  loadUnpaid();
}

// Clear the ticket when the cashier changes the order type.
function clearTicketForTypeChange() {
  orderItems = [];
  newItems = [];
  loadedOrder = null;
  pendingOrderId = null;
  pendingDiscountApplied = false;
  currentTable = null;
  currentTableNumber = null;
  resetPromotionPreview();
  const codeEl = document.getElementById("discountCode");
  if (codeEl) {
    codeEl.value = "";
    codeEl.disabled = false;
  }
  const tag = document.getElementById("orderTag");
  if (tag) tag.hidden = true;
  document.querySelectorAll(".table-btn.selected").forEach((btn) => btn.classList.remove("selected"));
  hideReceiptActions();
  document.getElementById("orderSection").style.display = "none";
  renderOrder();
}

function setOrderType(next) {
  if (next === orderType) return;
  if (orderItems.length > 0 || newItems.length > 0) {
    if (!confirm(t("pos_type_switch_warn"))) return;
  }
  orderType = next;
  clearTicketForTypeChange();
  updateOrderTypeUI();
}

document.querySelectorAll("[data-order-type]").forEach((btn) => {
  btn.addEventListener("click", () => setOrderType(btn.dataset.orderType));
});

const _deliveryAddress = document.getElementById("deliveryAddress");
if (_deliveryAddress) _deliveryAddress.addEventListener("input", renderOrder);

// Select table
function selectTable(table, btn) {
  // A table always means a dine-in order.
  if (orderType !== "dine_in") {
    orderType = "dine_in";
    updateOrderTypeUI();
  }
  lastPaidOrderId = null;
  hideReceiptActions();

  const resuming = currentTable === table.id;
  if (!resuming) {
    orderItems = [];
    newItems = [];
    loadedOrder = null;
    pendingOrderId = null;
    pendingDiscountApplied = false;
    resetPromotionPreview();
    const tag = document.getElementById("orderTag");
    if (tag) tag.hidden = true;
    const codeEl = document.getElementById("discountCode");
    if (codeEl) {
      codeEl.value = "";
      codeEl.disabled = false;
    }
  }

  currentTable = table.id;
  currentTableNumber = table.table_number;
  document.querySelectorAll(".table-btn").forEach((b) => {
    b.classList.remove("selected");
  });
  if (btn) btn.classList.add("selected");
  document.getElementById("orderSection").style.display = "none";
  renderOrder();
  clearStatus();
  updateOrderTypeUI();
  if (resuming) {
    loadMenu();
    return;
  }
  loadMenu();
  loadOpenOrderForTable(table.id);
}

// Load menu items.
// The sync client keeps the catalog on the device and asks the server only for
// what changed since the last sync; the plain endpoint stays as a fallback so a
// failed sync can never leave the till with no menu at all.
async function loadMenu() {
  let categories = null;

  if (window.RManSync) {
    try {
      categories = await window.RManSync.fetchCatalog(authHeaders());
      // An empty device cache means the previous cursor bought nothing back:
      // start over once rather than showing an empty menu.
      if (categories && categories.length === 0) {
        categories = await window.RManSync.fetchCatalog(authHeaders(), { force: true });
      }
    } catch (err) {
      categories = null;
    }
  }

  if (!categories) {
    let res;
    try {
      res = await fetch("/api/menu", { headers: authHeaders() });
    } catch (err) {
      showStatus(t("pos_load_menu_fail", { error: err.message }));
      return;
    }
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      showStatus(t("pos_load_menu_fail", { error: await parseError(res) }));
      return;
    }
    const data = await res.json();
    categories = Array.isArray(data) ? data : (data?.categories || []);
  }

  displayedMenuCategories = categories;
  renderMenu(categories);
  document.getElementById("menuSection").style.display = "block";
}

// Drop the stale cache (often left over from another restaurant or a removed
// item) and fetch the whole menu again.
function menuItemName(id) {
  if (!id) return null;
  const fromCart = (orderItems || []).find((it) => it.id === id);
  if (fromCart && fromCart.name) return fromCart.name;
  const cats = displayedMenuCategories || [];
  for (const c of cats) {
    const it = (c.items || []).find((x) => x.id === id);
    if (it && it.name) return it.name;
  }
  return null;
}

async function refreshMenu() {
  if (window.RManSync) {
    try { window.RManSync.resetSync(); } catch (e) { /* ignore */ }
  }
  displayedMenuCategories = null;
  await loadMenu();
}

// Every course in the loaded menu, ordered by its course_sort. Items with no
// course sit under the empty key so they stay reachable.
function courseKeys(categories) {
  const seen = new Map();
  for (const cat of categories) {
    for (const mi of cat.items || []) {
      const key = mi.course || "";
      const sort = Number(mi.course_sort || 0);
      if (!seen.has(key) || sort < seen.get(key)) seen.set(key, sort);
    }
  }
  return [...seen.entries()]
    .sort((a, b) => a[1] - b[1] || String(a[0]).localeCompare(String(b[0])))
    .map((entry) => entry[0]);
}

// Render the category/item buttons for a loaded catalog.
function renderMenu(categories) {
  const container = document.getElementById("menuList");
  if (!container) return;
  container.innerHTML = "";

  const tabsBox = document.getElementById("menuTabs");
  if (tabsBox) tabsBox.innerHTML = "";

  const searchEl = document.getElementById("menuSearch");
  const query = String((searchEl && searchEl.value) || "").trim().toLowerCase();

  // Category keys for the tab bar.
  const categoryKeys = categories.map((cat, idx) => String(cat.id || cat.name || idx));
  if (!categoryKeys.includes(selectedCategory)) selectedCategory = "all";

  if (tabsBox) {
    const addTab = (key, label) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ui-tab" + (selectedCategory === key ? " active" : "");
      btn.textContent = label;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", selectedCategory === key ? "true" : "false");
      btn.addEventListener("click", () => {
        selectedCategory = key;
        renderMenu(categories);
      });
      tabsBox.appendChild(btn);
    };
    addTab("all", t("pos_all_categories"));
    categories.forEach((cat, idx) => addTab(categoryKeys[idx], cat.name));
  }

  // A course bar only appears once a manager filed something under a course.
  const keys = courseKeys(categories);
  const hasCourses = keys.some((key) => key !== "");
  if (!hasCourses) selectedCourse = "all";
  else if (selectedCourse !== "all" && !keys.includes(selectedCourse)) selectedCourse = "all";
  if (hasCourses) {
    const bar = document.createElement("div");
    bar.className = "course-filter";
    ["all", ...keys].forEach((key) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `course-btn${selectedCourse === key ? " active" : ""}`;
      button.textContent = key === "all" ? t("course_all") : key || t("course_none");
      button.addEventListener("click", () => {
        selectedCourse = key;
        renderMenu(categories);
      });
      bar.appendChild(button);
    });
    container.appendChild(bar);
  }

  let renderedCount = 0;
  const visibleCategories = selectedCategory === "all"
    ? categories
    : categories.filter((_, idx) => categoryKeys[idx] === selectedCategory);

  visibleCategories.forEach((cat) => {
    const items = (cat.items || []).filter((mi) => {
      if (selectedCourse !== "all" && (mi.course || "") !== selectedCourse) return false;
      if (query && !String(mi.name || "").toLowerCase().includes(query)) return false;
      return true;
    });
    if (items.length === 0) return;
    if (selectedCategory === "all") {
      const catDiv = document.createElement("div");
      catDiv.className = "menu-category";
      catDiv.innerHTML = `<div class="menu-category-name"><strong>${escapeHtml(cat.name)}</strong></div>`;
      container.appendChild(catDiv);
    }
    items.forEach((mi) => {
      const soldOut = mi.is_available === false;
      const el = document.createElement("div");
      el.className = soldOut ? "menu-item sold-out" : "menu-item";
      const nameEl = document.createElement("span");
      nameEl.className = "menu-item-name";
      nameEl.textContent = mi.name;
      const priceEl = document.createElement("span");
      priceEl.className = "menu-item-price";
      if (soldOut) {
        el.textContent = t("sold_out_line", { name: mi.name });
      } else {
        nameEl.textContent = mi.name;
        priceEl.textContent = `${Number(mi.price).toFixed(2)} ${t("currency")}`.trim();
        el.appendChild(nameEl);
        el.appendChild(priceEl);
      }
      if (soldOut) {
        el.setAttribute("aria-disabled", "true");
        el.setAttribute("role", "button");
        el.setAttribute("tabindex", "-1");
        container.appendChild(el);
        renderedCount += 1;
        return;
      }
      el.setAttribute("role", "button");
      el.setAttribute("tabindex", "0");
      el.setAttribute("aria-label", t("price_line", { name: mi.name, price: Number(mi.price).toFixed(2) }));
      el.addEventListener("click", () => addItemToOrder(mi));
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          addItemToOrder(mi);
        }
      });
      container.appendChild(el);
      renderedCount += 1;
    });
  });

  if (renderedCount === 0) {
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.style.fontSize = "0.9rem";
    empty.textContent = query ? t("pos_search_empty") : t("pos_no_results");
    container.appendChild(empty);
  }
}

// Add item to order
function addItemToOrder(item) {
  if (item.is_available === false) {
    showStatus(t("pos_sold_out_add", { name: item.name }));
    return;
  }
  // A ticket already sent to the kitchen is paid, not edited: adding a line
  // here would never reach the server. Start a new order instead.
  if (pendingOrderId && !loadedOrder) {
    showStatus(t("pos_sent_locked"));
    return;
  }
  // An unpaid order is still editable: new lines go to the server at payment.
  const cart = loadedOrder ? newItems : orderItems;
  const exists = cart.find((i) => i.id === item.id);
  if (exists) {
    exists.quantity += 1;
  } else {
    cart.push({ ...item, quantity: 1 });
  }
  document.getElementById("orderSection").style.display = "block";
  renderOrder();
  schedulePromotionPreview();
}

// Remove item, with one-step undo: a wrong tap must not cost the line.
function removeItem(id) {
  const before = {
    orderItems: orderItems.map((i) => ({ ...i })),
    newItems: newItems.map((i) => ({ ...i })),
    section: document.getElementById("orderSection").style.display,
  };
  if (loadedOrder) {
    // Stored lines cannot be deleted; only the lines added in this session.
    newItems = newItems.filter((i) => i.id !== id);
  } else {
    orderItems = orderItems.filter((i) => i.id !== id);
    if (orderItems.length === 0) {
      document.getElementById("orderSection").style.display = "none";
    }
  }
  renderOrder();
  schedulePromotionPreview();
  if (window.RManUI) {
    window.RManUI.toast(t("pos_item_removed"), "info", {
      label: t("undo"),
      onClick: () => {
        orderItems = before.orderItems;
        newItems = before.newItems;
        document.getElementById("orderSection").style.display = before.section;
        renderOrder();
        schedulePromotionPreview();
      },
    });
  }
}

// Plus or minus on an order line. Minus at one removes the line.
function changeQuantity(id, delta) {
  const cart = loadedOrder ? newItems : orderItems;
  const item = cart.find((i) => i.id === id);
  if (!item) return;
  const next = Number(item.quantity) + delta;
  if (next <= 0) {
    removeItem(id);
    return;
  }
  item.quantity = next;
  renderOrder();
  schedulePromotionPreview();
}

function cartKey() {
  // A loaded order is priced with its stored lines, so its id is part of the key.
  const lines = loadedOrder ? newItems : orderItems;
  return JSON.stringify([
    loadedOrder ? loadedOrder.id : null,
    lines.map((it) => [it.id, it.quantity, Number(it.price || 0)]),
  ]);
}

function resetPromotionPreview() {
  clearTimeout(promoPreviewTimer);
  promoPreview = 0;
  promoPreviewKey = "";
}

// One short wait per burst of taps: the cashier adds three lines, the server is
// asked once.
function schedulePromotionPreview() {
  clearTimeout(promoPreviewTimer);
  promoPreviewTimer = setTimeout(refreshPromotionPreview, 250);
}

async function refreshPromotionPreview() {
  resetPromotionPreview();
  // A ticket already with the kitchen is paid, not repriced here.
  if (pendingOrderId && !loadedOrder) {
    renderOrder();
    return;
  }
  // A saved unpaid order is quoted with its stored lines plus the lines added
  // now, so the cashier sees the automatic discount before paying.
  const lines = loadedOrder ? newItems : orderItems;
  if ((!loadedOrder && lines.length === 0) || !navigator.onLine) {
    renderOrder();
    return;
  }
  const key = cartKey();
  promoPreviewKey = key;
  const body = {
    items: lines.map((it) => ({
      menu_item_id: it.id,
      quantity: Number(it.quantity),
      unit_price: Number(it.price || 0),
    })),
  };
  if (loadedOrder) body.order_id = loadedOrder.id;
  try {
    const res = await fetch("/api/promotions/preview", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(body),
    });
    if (handleUnauthorized(res)) return;
    const data = res.ok ? await res.json() : null;
    // Ignore an answer that arrived after the cart changed again.
    if (cartKey() !== promoPreviewKey) return;
    const discount = data ? Number(data.discount_total) || 0 : 0;
    if (discount === promoPreview) return;
    promoPreview = discount;
    renderOrder();
  } catch (err) {
    /* a promotion preview never blocks a sale */
  }
}

// Render order UI
function renderOrder() {
  const container = document.getElementById("orderList");
  const payBtn = document.getElementById("payBtn");

  let subtotal = 0;
  let taxTotal = 0;

  container.innerHTML = "";
  // Stored lines first (read-only), then the lines added in this session.
  const visibleItems = loadedOrder ? orderItems.concat(newItems) : orderItems;
  visibleItems.forEach((it, index) => {
    const isNew = loadedOrder ? index >= orderItems.length : true;
    const lineTotal = Number(it.quantity) * Number(it.price || 0);
    const lineTax = lineTaxFor(lineTotal);
    // A loaded order's stored lines are already inside its stored totals.
    if (!loadedOrder || isNew) {
      subtotal += lineTax.net;
      taxTotal += lineTax.tax;
    }

    const div = document.createElement("div");
    div.className = "menu-item order-line";
    const info = document.createElement("div");
    info.className = "line-info";
    const nameEl = document.createElement("div");
    nameEl.className = "line-name";
    nameEl.textContent = it.name;
    const metaEl = document.createElement("div");
    metaEl.className = "line-meta";
    metaEl.textContent = `${lineTotal.toFixed(2)} ${t("currency")}`.trim();
    info.append(nameEl, metaEl);
    // Tell the cashier and the guest how long this dish usually takes. An item
    // with no cooked history has no line.
    if (it.prep_minutes) {
      const estimate = document.createElement("div");
      estimate.className = "line-meta";
      estimate.textContent = t("prep_estimate", { min: it.prep_minutes });
      info.appendChild(estimate);
    }
    div.appendChild(info);
    if (isNew) {
      // Quantity stepper: plus adds a portion, minus at one removes the line.
      const qtyBox = document.createElement("div");
      qtyBox.className = "qty-controls";
      const incBtn = document.createElement("button");
      incBtn.type = "button";
      incBtn.className = "qty-btn";
      incBtn.setAttribute("data-inc", it.id);
      incBtn.setAttribute("aria-label", t("pos_qty_inc", { name: it.name }));
      incBtn.textContent = "+";
      const qtyEl = document.createElement("span");
      qtyEl.className = "qty-value";
      qtyEl.textContent = String(it.quantity);
      const decBtn = document.createElement("button");
      decBtn.type = "button";
      decBtn.className = "qty-btn";
      decBtn.setAttribute("data-dec", it.id);
      decBtn.setAttribute("aria-label", t("pos_qty_dec", { name: it.name }));
      decBtn.textContent = "−";
      qtyBox.append(incBtn, qtyEl, decBtn);
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "btn-small";
      removeBtn.setAttribute("data-remove", it.id);
      removeBtn.textContent = t("remove");
      div.append(qtyBox, removeBtn);
    }
    container.appendChild(div);
  });

  container.querySelectorAll("[data-remove]").forEach((btn) => {
    btn.addEventListener("click", () => removeItem(btn.dataset.remove));
  });
  container.querySelectorAll("[data-inc]").forEach((btn) => {
    btn.addEventListener("click", () => changeQuantity(btn.dataset.inc, 1));
  });
  container.querySelectorAll("[data-dec]").forEach((btn) => {
    btn.addEventListener("click", () => changeQuantity(btn.dataset.dec, -1));
  });

  // For an inclusive restaurant the guest pays the menu price, so the sum of
  // net + VAT must land back on it, line by line. A loaded order starts from
  // the totals the server stored, plus the lines added in this session.
  const num = (value) => Number(value) || 0;
  const billBase = loadedOrder ? num(loadedOrder.subtotal) + subtotal : roundMoney(subtotal);
  const previewDiscount = Math.min(promoPreview, roundMoney(billBase + taxTotal));
  const sub = billBase;
  const disc = (loadedOrder ? num(loadedOrder.discount_total) : 0) + previewDiscount;
  const tax = loadedOrder ? num(loadedOrder.tax_amount) + taxTotal : roundMoney(taxTotal);
  const grandTotal = loadedOrder
    ? num(loadedOrder.grand_total) + roundMoney(subtotal + taxTotal) - previewDiscount
    : roundMoney(subtotal + taxTotal - previewDiscount);

  document.getElementById("subtotal").textContent = roundMoney(sub).toFixed(2);
  document.getElementById("discount").textContent = disc.toFixed(2);
  document.getElementById("tax").textContent = roundMoney(tax).toFixed(2);
  document.getElementById("grandTotal").textContent = grandTotal.toFixed(2);
  payBtn.textContent = t("pos_pay_total", {
    total: `${grandTotal.toFixed(2)} ${t("currency")}`.trim(),
  });

  // The side panel shows a placeholder until a table or an item is chosen.
  const empty = document.getElementById("orderEmpty");
  if (empty) empty.hidden = visibleItems.length > 0;

  const addOrderBtn = document.getElementById("addOrderBtn");
  const ready = !orderTargetReady() || visibleItems.length === 0;
  payBtn.disabled = ready;

  // Say why the pay button will not work, instead of a silent disabled state.
  const hint = document.getElementById("payHint");
  if (hint) {
    let text = "";
    if (visibleItems.length === 0) text = t("pos_hint_add_items");
    else if (!orderTargetReady())
      text = orderType === "delivery" ? t("pos_hint_enter_address") : t("pos_hint_pick_table");
    hint.textContent = text;
    hint.hidden = !text;
  }
  if (addOrderBtn) {
    // An order already with the kitchen is paid, not sent again.
    addOrderBtn.disabled = ready || !!loadedOrder || !!pendingOrderId;
  }

  // The ticket stays on screen after it goes to the kitchen, so the cashier
  // needs one clear way out to the next sale.
  const newOrderBtn = document.getElementById("newOrderBtn");
  if (newOrderBtn) newOrderBtn.hidden = !pendingOrderId;

  const mobileBtn = document.getElementById("mobileCartBtn");
  if (mobileBtn) {
    const mobileCount = document.getElementById("mobileCartCount");
    const mobileTotal = document.getElementById("mobileCartTotal");
    if (mobileCount) mobileCount.textContent = t("pos_items_count", { count: visibleItems.length });
    if (mobileTotal) mobileTotal.textContent = grandTotal.toFixed(2);
    mobileBtn.hidden = visibleItems.length === 0;
  }
}

// Open the table's latest unpaid order in the till so it can be paid here.
async function loadOpenOrderForTable(tableId) {
  if (orderType !== "dine_in") return;
  let data;
  try {
    const res = await fetch(`/api/orders?table_id=${encodeURIComponent(tableId)}`, {
      headers: authHeaders(),
    });
    if (handleUnauthorized(res)) return;
    if (!res.ok) return;
    data = await res.json();
  } catch (err) {
    return;
  }
  // The cashier may have moved to another table while the list was loading.
  if (tableId !== currentTable) return;

  const closed = ["paid", "cancelled", "refunded", "voided"];
  const open = (data.orders || []).find(
    (order) => order.payment_status !== "paid" && !closed.includes(order.status)
  );
  if (!open) return;

  loadedOrder = {
    id: open.id,
    subtotal: open.subtotal,
    discount_total: open.discount_total,
    tax_amount: open.tax_amount,
    grand_total: open.grand_total,
  };
  pendingOrderId = open.id;
  pendingDiscountApplied = false;
  orderItems = (open.items || []).map((item) => ({
    id: item.id,
    name: item.name,
    quantity: Number(item.quantity),
    price: Number(item.unit_price),
  }));

  // The menu stays open: the cashier may add lines to the unpaid order.
  document.getElementById("menuSection").style.display = "block";
  document.getElementById("orderSection").style.display = "block";
  const tag = document.getElementById("orderTag");
  if (tag) tag.hidden = false;
  renderOrder();
  // Price the stored lines now, not only when the cashier presses Pay.
  schedulePromotionPreview();
  showStatus(
    t("pos_open_order_loaded", { total: Number(open.grand_total).toFixed(2) }),
    "success"
  );
}

// Clear the lines but keep the table: the guest is still seated.
function clearOrderItems() {
  orderItems = [];
  newItems = [];
  loadedOrder = null;
  resetPromotionPreview();
  const codeEl = document.getElementById("discountCode");
  if (codeEl) codeEl.value = "";
  const tag = document.getElementById("orderTag");
  if (tag) tag.hidden = true;
  document.getElementById("orderSection").style.display = "none";
  renderOrder();
}

// Reset POS state after a completed/queued checkout.
function resetOrderUI() {
  orderItems = [];
  newItems = [];
  currentTable = null;
  currentTableNumber = null;
  pendingOrderId = null;
  pendingDiscountApplied = false;
  loadedOrder = null;
  resetPromotionPreview();
  const tag = document.getElementById("orderTag");
  if (tag) tag.hidden = true;
  const codeEl = document.getElementById("discountCode");
  if (codeEl) {
    codeEl.value = "";
    codeEl.disabled = false;
  }
  // The table buttons keep their "selected" class across a menu reload, so
  // clear it here or the next sale looks like it is still on that table.
  document.querySelectorAll(".table-btn.selected").forEach((btn) => {
    btn.classList.remove("selected");
  });
  const deliveryField = document.getElementById("deliveryAddress");
  if (deliveryField) deliveryField.value = "";
  // A takeaway or delivery cashier keeps taking orders, so keep the menu open.
  document.getElementById("orderSection").style.display = "none";
  updateOrderTypeUI();
  renderOrder();
}

// Print the invoice of a completed sale as an A4 page via the browser.
// The window is opened synchronously (inside the click) so popup blockers
// do not eat it, then filled in once the invoice has been issued/fetched.
async function printPaidInvoiceA4(orderId) {
  if (!orderId || !window.fetchInvoice) return;
  const win = window.open("", "_blank");
  if (!win) {
    showStatus(t("print_window_blocked"), "error");
    return;
  }
  try {
    const invoice = await window.fetchInvoice(orderId);
    if (!invoice || !window.writeA4Document) {
      win.close();
      showStatus(t("print_invoice_missing"), "error");
      return;
    }
    window.writeA4Document(win, invoice);
  } catch (err) {
    win.close();
    showStatus(t("print_invoice_fail", { error: err.message }), "error");
  }
}

// Pay order
/** Save one offline checkout. The key makes re-enqueue of the same sale a refresh, not a twin. */
function queueOfflineCheckout(idempotencyKey, grandTotal) {
  const result = offlineQueue.enqueueCheckout({
    clientUuid: idempotencyKey,
    currentTable,
    orderType,
    delivery_address:
      orderType === "delivery"
        ? (document.getElementById("deliveryAddress")?.value || "").trim()
        : null,
    branch_id: currentBranch,
    restaurant_id: currentRestaurantId(),
    orderItems: orderItems.map((it) => ({ ...it })),
    grandTotal,
    idempotencyKey,
  });
  if (result && result.ok === false) {
    showStatus(t("queue_full"), "error");
  }
  renderSyncChip();
  return result;
}

// Send the lines added on top of a loaded order, so the stored totals include
// them before the payment starts.
async function flushNewItems() {
  if (!loadedOrder || newItems.length === 0) return true;
  try {
    const res = await fetch(`/api/orders/${loadedOrder.id}/items`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        items: newItems.map((it) => ({
          menu_item_id: it.id,
          quantity: it.quantity,
          unit_price: Number(it.price || 0),
        })),
      }),
    });
    if (handleUnauthorized(res)) return false;
    if (!res.ok) {
      showStatus(t("pos_add_items_fail", { error: await parseError(res) }));
      return false;
    }
    const data = await res.json();
    if (!data?.order) {
      showStatus(t("unexpected_response"));
      return false;
    }
    loadedOrder = { ...loadedOrder, ...data.order };
    newItems = [];
    renderOrder();
    schedulePromotionPreview();
    return true;
  } catch (err) {
    showStatus(t("pos_add_items_fail", { error: err.message }));
    return false;
  }
}

async function payOrder() {
  if (orderItems.length === 0 && newItems.length === 0) {
    showStatus(t("pos_select_first"));
    return;
  }
  if (!orderTargetReady()) {
    showStatus(
      t(orderType === "delivery" ? "pos_delivery_address_required" : "pos_select_first")
    );
    return;
  }
  if (branchCount > 0 && !currentBranch) {
    showStatus(t("branch_required"));
    document.getElementById("branchSelect").focus();
    return;
  }

  // Every sale belongs to a shift, or the cash report cannot reconcile it.
  // Offline sales are exempt: the page cannot ask the server, and the sale is
  // more important than the bookkeeping.
  if (navigator.onLine) {
    try {
      const shiftRes = await fetch("/api/shifts/current", { headers: authHeaders() });
      if (shiftRes.ok) {
        const shiftData = await shiftRes.json();
        if (!shiftData.shift) {
          showStatus(t("pos_no_shift_open"), "error");
          return;
        }
      }
    } catch (err) {
      /* a network blip must not stop a sale */
    }
  }

  const payBtn = document.getElementById("payBtn");
  payBtn.disabled = true;
  clearStatus();

  const grandTotal = Number(document.getElementById("grandTotal").textContent);
  const idempotencyKey = "co-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  const methodEl = document.getElementById("paymentMethod");
  const paymentMethod = methodEl && methodEl.value ? methodEl.value : "cash";
  const codeEl = document.getElementById("discountCode");
  const discountCode = codeEl ? codeEl.value.trim() : "";

  if (!navigator.onLine) {
    // A code can only be validated by the server; queueing it would silently
    // charge the guest the undiscounted total later.
    if (discountCode) {
      showStatus(t("discount_offline"));
      payBtn.disabled = false;
      return;
    }
    queueOfflineCheckout(idempotencyKey, grandTotal);
    lastPaidOrderId = null;
    hideReceiptActions();
    showStatus(t("offline_saved"), "success");
    resetOrderUI();
    await loadTables();
    payBtn.disabled = true;
    return;
  }

  // 1. Create the order (or reuse the one a failed payment left behind).
  let orderId = pendingOrderId;
  if (!orderId) try {
    const res = await fetch("/api/orders", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        // Takeaway and delivery have no table: leave the key out instead of
        // sending null, so the request stays valid for every order type.
        table_id: orderType === "dine_in" ? currentTable : undefined,
        order_type: orderType,
        delivery_address:
          orderType === "delivery"
            ? document.getElementById("deliveryAddress").value.trim()
            : undefined,
        branch_id: currentBranch,
        items: orderItems.map((it) => ({
          menu_item_id: it.id,
          quantity: it.quantity,
          unit_price: Number(it.price || 0),
        })),
        idempotency_key: idempotencyKey,
      }),
    });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      let errData = null;
      try { errData = await res.clone().json(); } catch (e) { errData = null; }
      const msg = await parseError(res);
      const menuItemId = errData && errData.error && errData.error.details ? errData.error.details.menu_item_id : null;
      if (menuItemId || /invalid menu item/i.test(msg)) {
        const name = menuItemName(menuItemId);
        const el = document.getElementById("posStatus");
        if (el) {
          el.innerHTML = "";
          const span = document.createElement("span");
          span.textContent = t("pos_invalid_menu_item", { name: name || t("pos_unknown_item") });
          el.appendChild(span);
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "btn-secondary";
          btn.textContent = t("pos_refresh_menu");
          btn.style.marginInlineStart = "0.5rem";
          btn.addEventListener("click", () => { refreshMenu().catch(() => {}); });
          el.appendChild(btn);
          el.className = "alert alert-error";
          el.style.display = "block";
        }
        if (window.RManUI) window.RManUI.toast(t("pos_invalid_menu_item", { name: name || t("pos_unknown_item") }), "error");
      } else {
        showStatus(t("create_order_fail", { error: msg }));
      }
      payBtn.disabled = false;
      return;
    }
    const data = await res.json();
    orderId = data?.order?.id;
    if (!orderId) {
      showStatus(t("unexpected_response"));
      payBtn.disabled = false;
      return;
    }
    pendingOrderId = orderId;
  } catch (err) {
    queueOfflineCheckout(idempotencyKey, grandTotal);
    lastPaidOrderId = null;
    hideReceiptActions();
    showStatus(t("conn_saved"), "error");
    resetOrderUI();
    await loadTables();
    payBtn.disabled = true;
    return;
  }

  // The extra lines must be stored before the money is taken.
  if (!(await flushNewItems())) {
    payBtn.disabled = false;
    return;
  }

  // Automatic promotions (happy hour, BOGO, combo) are priced by the server.
  // A failure here must not stop the sale: the cashier still charges the
  // plain total, and the manager can check the promotion later.
  if (navigator.onLine) {
    try {
      const promoRes = await fetch(`/api/orders/${orderId}/promotions/auto-apply`, {
        method: "POST",
        headers: authHeaders(),
      });
      if (handleUnauthorized(promoRes)) return;
      if (promoRes.ok) {
        const promo = await promoRes.json();
        if (promo && Number(promo.count) > 0 && promo.order) {
          const discountEl = document.getElementById("discount");
          if (discountEl) {
            discountEl.textContent = Number(promo.order.discount_total || 0).toFixed(2);
          }
          const totalEl = document.getElementById("grandTotal");
          if (totalEl) totalEl.textContent = Number(promo.order.grand_total || 0).toFixed(2);
        }
      }
    } catch (err) {
      /* a promotion is optional; the sale is not */
    }
  }

  // 2. Apply the discount code, if any, and pay the total the server computed.
  let amount = Number(document.getElementById("grandTotal").textContent) || grandTotal;
  if (discountCode && !pendingDiscountApplied) {
    try {
      const validateRes = await fetch(
        `/api/discounts/validate?code=${encodeURIComponent(discountCode)}`,
        { headers: authHeaders() }
      );
      if (handleUnauthorized(validateRes)) return;
      const valid = validateRes.ok ? await validateRes.json() : null;
      if (!valid || !valid.valid) {
        showStatus(t("discount_invalid", { code: discountCode }));
        payBtn.disabled = false;
        return;
      }
      const applyRes = await fetch(`/api/orders/${orderId}/discounts`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ discount_id: valid.discount.id }),
      });
      if (!applyRes.ok) {
        showStatus(t("discount_apply_fail", { error: await parseError(applyRes) }));
        payBtn.disabled = false;
        return;
      }
      const applied = await applyRes.json();
      amount = Number(applied?.order?.grand_total ?? grandTotal);
      const discountEl = document.getElementById("discount");
      if (discountEl && applied?.order?.total_discount != null) {
        discountEl.textContent = Number(applied.order.total_discount).toFixed(2);
      }
      const totalEl = document.getElementById("grandTotal");
      if (totalEl) totalEl.textContent = amount.toFixed(2);
      pendingDiscountApplied = true;
    } catch (err) {
      showStatus(t("discount_apply_fail", { error: err.message }));
      payBtn.disabled = false;
      return;
    }
  }

  try {
    const res = await fetch(`/api/orders/${orderId}/payments`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        amount,
        payment_method: paymentMethod,
        idempotency_key: idempotencyKey + "-pay",
      }),
    });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      showStatus(t("pay_fail", { error: await parseError(res) }));
      payBtn.disabled = false;
      return;
    }
  } catch (err) {
    // The order already exists and may carry a discount: queueing the sale now
    // would create a second order. Leave the drawer on screen until the payment
    // can be retried.
    showStatus(t("pay_retry"), "error");
    payBtn.disabled = false;
    return;
  }

  // 3. Free the table. A takeaway or delivery order has none.
  if (currentTable) {
    try {
      const res = await fetch(`/api/tables/${currentTable}`, {
        method: "PATCH",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ status: "free" }),
      });
      if (handleUnauthorized(res)) return;
      if (!res.ok) {
        // Payment succeeded; table status is secondary but surface the issue.
        showStatus(t("table_update_fail", { error: await parseError(res) }), "error");
      }
    } catch (err) {
      showStatus(t("table_update_fail", { error: err.message }), "error");
    }
  }

  showStatus(t("paid_ok"), "success");
  lastPaidOrderId = orderId;
  const receiptActions = document.getElementById("receiptActions");
  if (receiptActions) receiptActions.style.display = "block";
  const printA4Btn = document.getElementById("printA4Btn");
  if (printA4Btn) printA4Btn.disabled = false;
  resetOrderUI();
  await loadTables();
  loadUnpaid();
  payBtn.disabled = true;
}

document.getElementById("payBtn").addEventListener("click", payOrder);

// Send the order to the kitchen now and take payment later.
async function sendOrderToKitchen() {
  if (orderItems.length === 0) {
    showStatus(t("pos_select_first"));
    return;
  }
  if (!orderTargetReady()) {
    showStatus(
      t(orderType === "delivery" ? "pos_delivery_address_required" : "pos_select_first")
    );
    return;
  }
  if (branchCount > 0 && !currentBranch) {
    showStatus(t("pos_branch_first"));
    document.getElementById("branchSelect").focus();
    return;
  }
  if (!navigator.onLine) {
    showStatus(t("pos_add_order_offline"));
    return;
  }
  // A failed payment already left an unpaid order on the server. Sending the
  // same lines again would cook them twice and leave two orders open.
  if (pendingOrderId) {
    showStatus(t("pos_add_order_pending"));
    return;
  }

  const addBtn = document.getElementById("addOrderBtn");
  const payBtn = document.getElementById("payBtn");
  addBtn.disabled = true;
  payBtn.disabled = true;
  clearStatus();

  const idempotencyKey = "ao-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  try {
    const res = await fetch("/api/orders", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        // Takeaway and delivery have no table: leave the key out instead of
        // sending null, so the request stays valid for every order type.
        table_id: orderType === "dine_in" ? currentTable : undefined,
        order_type: orderType,
        delivery_address:
          orderType === "delivery"
            ? document.getElementById("deliveryAddress").value.trim()
            : undefined,
        branch_id: currentBranch,
        items: orderItems.map((it) => ({
          menu_item_id: it.id,
          quantity: it.quantity,
          unit_price: Number(it.price || 0),
        })),
        idempotency_key: idempotencyKey,
      }),
    });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      showStatus(t("pos_add_order_fail", { error: await parseError(res) }));
      addBtn.disabled = false;
      payBtn.disabled = false;
      return;
    }
    const data = await res.json();
    if (!data?.order?.id) {
      showStatus(t("unexpected_response"));
      addBtn.disabled = false;
      payBtn.disabled = false;
      return;
    }

    // Keep the ticket on screen so the cashier can take payment right after.
    // The order now lives on the server, so the lines are no longer editable.
    loadedOrder = null;
    newItems = [];
    pendingOrderId = data.order.id;
    lastPaidOrderId = null;
    hideReceiptActions();
    // The order exists now; its stored total is what the cashier sees until
    // the promotions are priced at payment.
    resetPromotionPreview();
    const tag = document.getElementById("orderTag");
    if (tag) tag.hidden = false;
    document.getElementById("orderSection").style.display = "block";
    renderOrder();
    showStatus(t("pos_add_order_kept"), "success");
    // The table is now occupied; refresh the board without losing it.
    await loadTables();
    loadUnpaid();
  } catch (err) {
    showStatus(t("pos_add_order_fail", { error: err.message }));
    addBtn.disabled = false;
    payBtn.disabled = false;
  }
}

document.getElementById("addOrderBtn").addEventListener("click", sendOrderToKitchen);

const _menuSearch = document.getElementById("menuSearch");
if (_menuSearch) {
  _menuSearch.addEventListener("input", () => {
    if (displayedMenuCategories) renderMenu(displayedMenuCategories);
  });
}

const _changeTableBtn = document.getElementById("changeTableBtn");
if (_changeTableBtn) {
  _changeTableBtn.addEventListener("click", () => {
    currentTable = null;
    currentTableNumber = null;
    document.querySelectorAll(".table-btn.selected").forEach((b) => b.classList.remove("selected"));
    updateOrderTypeUI();
    loadTables().catch(() => {});
  });
}

const _mobileCartBtn = document.getElementById("mobileCartBtn");
if (_mobileCartBtn) {
  _mobileCartBtn.addEventListener("click", () => {
    const panel = document.getElementById("orderPanel");
    if (panel) panel.scrollIntoView({ behavior: "smooth" });
  });
}

document.getElementById("newOrderBtn").addEventListener("click", startNewOrder);

const _refreshUnpaid = document.getElementById("refreshUnpaidBtn");
if (_refreshUnpaid) _refreshUnpaid.addEventListener("click", () => loadUnpaid());

// Changing how the guest pays is a fresh choice; drop any stale message.
const _paymentMethod = document.getElementById("paymentMethod");
if (_paymentMethod) _paymentMethod.addEventListener("change", clearStatus);

const _refreshTables = document.getElementById("refreshTablesBtn");
if (_refreshTables) {
  _refreshTables.addEventListener("click", () => {
    loadTables().catch((err) => showStatus(err.message));
  });
}

const _printA4Btn = document.getElementById("printA4Btn");
if (_printA4Btn) {
  _printA4Btn.addEventListener("click", function () {
    if (lastPaidOrderId) printPaidInvoiceA4(lastPaidOrderId);
  });
}

// A queued sale in the shape the batch endpoint expects. `expected_unit_price`
// is what the cashier saw, so a reprice during the outage comes back as a
// warning instead of a silently different total.
function toSyncOrder(payload) {
  const tableId = payload.currentTable || null;
  const type = payload.orderType || (tableId ? "dine_in" : "takeaway");
  return {
    client_uuid: payload.clientUuid,
    table_id: tableId,
    branch_id: payload.branch_id || null,
    order_type: type,
    delivery_address: payload.delivery_address || undefined,
    items: (payload.orderItems || []).map((it) => ({
      menu_item_id: it.id,
      quantity: it.quantity,
      unit_price: Number(it.price || 0),
      expected_unit_price: Number(it.price || 0),
    })),
  };
}

/** Record the cash payment for a stored order and free its table. */
async function settleSyncedOrder(entry, result) {
  const amount = Number(result.grand_total ?? entry.payload.grandTotal);
  const res = await fetch(`/api/orders/${result.order_id}/payments`, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      amount,
      payment_method: "cash",
      // The sale's own key, so a second attempt after a timeout does not take
      // the money twice.
      idempotency_key: entry.client_uuid + "-pay",
    }),
  });
  if (!res.ok) {
    const err = new Error(`payment failed: ${res.status}`);
    err.status = res.status;
    throw err;
  }

  if (entry.payload.currentTable) {
    await fetch(`/api/tables/${entry.payload.currentTable}`, {
      method: "PATCH",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ status: "free" }),
    }).catch(() => {});
  }
}

/**
 * Replay the due queue in one request instead of one request per sale.
 * Returns one outcome per entry; the queue parks a rejected sale and keeps the
 * rest of the batch moving.
 */
async function processBatch(entries) {
  const res = await fetch("/api/sync/orders", {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      batch_id: offlineQueue.newClientUuid(),
      orders: entries.map((entry) => toSyncOrder(entry.payload)),
    }),
  });
  if (!res.ok) {
    const err = new Error(`batch failed: ${res.status}`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  const results = new Map((data.results || []).map((r) => [r.client_uuid, r]));
  const outcomes = [];
  const conflictMessages = [];
  const conflicts = [];
  const mismatchCount = { n: 0 };

  for (const entry of entries) {
    const result = results.get(entry.client_uuid);
    if (!result) {
      outcomes.push({ client_uuid: entry.client_uuid, ok: false, error: "no result from server" });
      continue;
    }
    if (result.status === "conflict") {
      conflictMessages.push(result.message || "rejected by server");
      conflicts.push({ entry, result });
      outcomes.push({
        client_uuid: entry.client_uuid,
        ok: false,
        permanent: true,
        error: result.message || "rejected by server",
      });
      continue;
    }
    if (Array.isArray(result.warnings) && result.warnings.length) {
      mismatchCount.n += result.warnings.filter((w) => w && w.code === "price_mismatch").length;
    }
    try {
      await settleSyncedOrder(entry, result);
      outcomes.push({ client_uuid: entry.client_uuid, ok: true });
    } catch (err) {
      outcomes.push({ client_uuid: entry.client_uuid, ok: false, status: err.status, error: err.message });
    }
  }

  // A stale cache can leave removed items on the till: refresh the menu so the
  // cashier does not keep selling a deleted line.
  if (conflictMessages.some((m) => /invalid menu item/i.test(m)) ||
      outcomes.some((o) => o && o.error && /invalid menu item/i.test(o.error))) {
    refreshMenu().catch(() => {});
  }

  // Surface sync conflicts and price mismatches instead of failing silently.
  if (conflictMessages.length) {
    showStatus(
      (conflictMessages.length === 1
        ? conflictMessages[0]
        : t("sync_conflicts", {
            count: conflictMessages.length,
            reasons: conflictMessages.join("؛ "),
          })),
      "error"
    );
    showConflictResolution(conflicts);
  } else if (mismatchCount.n > 0) {
    showStatus(t("sync_price_mismatch", { count: mismatchCount.n }), "error");
  }

  return outcomes;
}

offlineQueue.setBatchProcessor(processBatch);
if (navigator.onLine) runOfflineSync();
renderSyncChip();

// Live availability: the kitchen flags an item once and every till drops it.
function connectWs() {
  const token = localStorage.getItem("access_token");
  if (!token) return;
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${proto}//${location.host}/ws`, ["rman.v1", `bearer.${token}`]);
  socket.onmessage = (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch (err) {
      return;
    }
    if (message.type !== "menu.item.availability") return;

    if (window.RManSync) {
      window.RManSync.setAvailability(message.item_id, message.is_available);
      // Prefer the cached catalog when it has data; otherwise update the menu
      // that is actually on screen (it may have come from /api/menu) instead
      // of replacing it with an empty list.
      const cached = window.RManSync.toCategories(window.RManSync.loadCache());
      let categories = null;
      if (Array.isArray(cached) && cached.length > 0) {
        categories = cached;
      } else if (displayedMenuCategories) {
        categories = window.RManSync.setAvailabilityInCategories(
          displayedMenuCategories,
          message.item_id,
          message.is_available
        );
      }
      if (categories) {
        displayedMenuCategories = categories;
        renderMenu(categories);
      }
    }
    const inOrder = orderItems.find((it) => it.id === message.item_id);
    if (inOrder && message.is_available === false) {
      showStatus(t("sold_out_now", { name: inOrder.name }));
    }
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

// Init
loadTables().catch((err) => showStatus(err.message));
// A seated reservation lands here with ?table=<id>: open that table at once.
const seatTableId = new URLSearchParams(window.location.search).get("table");
if (seatTableId) {
  loadTables()
    .then(() => {
      const btn = document.querySelector(`.table-btn[data-table-id="${seatTableId}"]`);
      if (btn) btn.click();
    })
    .catch(() => {});
}
loadBranches().catch((err) => showStatus(err.message));

// A table turns red while the cashier watches: the board asks the server on a
// short timer, and at once when the tab becomes visible again.
function refreshTablesQuietly() {
  loadTables({ silent: true }).catch(() => {});
}
window.setInterval(() => {
  if (document.visibilityState === "visible") refreshTablesQuietly();
}, 60000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshTablesQuietly();
});

// Sales the server rejected during a replay are parked in the queue, not
// deleted; the cashier has to know before the shift closes.
const strandedOfflineSales = offlineQueue.getFailed();
if (strandedOfflineSales.length > 0) {
  showStatus(t("stranded_sales", { count: strandedOfflineSales.length }), "error");
}

// Re-render the dynamic parts of the till when the language is switched.
if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    if (displayedMenuCategories) renderMenu(displayedMenuCategories);
    renderOrder();
    loadTables().catch(() => {});
    const hint = document.getElementById("branchHint");
    if (hint) hint.textContent = t("branch_none");
  });
}
