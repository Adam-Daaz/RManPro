"use strict";

let currentTable = null;
let currentBranch = null;
let orderItems = [];
// The menu currently on screen, whether it came from the sync cache or from
// /api/menu. Kept so a live availability push can update it without clearing
// the till when the cache is empty.
let displayedMenuCategories = null;

const offlineQueue = new OfflineQueue();

// Every /api call needs the bearer token stored by login.js.
function authHeaders(extra = {}) {
  const token = localStorage.getItem("access_token");
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

function showStatus(message, type = "error") {
  const el = document.getElementById("posStatus");
  if (!el) return;
  el.textContent = message;
  el.className = type === "success" ? "alert alert-success" : "alert alert-error";
  el.style.display = "block";
}

function clearStatus() {
  const el = document.getElementById("posStatus");
  if (!el) return;
  el.style.display = "none";
  el.textContent = "";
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
async function loadTables() {
  let res;
  try {
    res = await fetch("/api/tables", { headers: authHeaders() });
  } catch (err) {
    showStatus(`فشل تحميل الطاولات: ${err.message}`);
    return;
  }
  if (handleUnauthorized(res)) return;
  if (!res.ok) {
    showStatus(`فشل تحميل الطاولات: ${await parseError(res)}`);
    return;
  }
  const data = await res.json();
  const tables = Array.isArray(data) ? data : (data?.tables || []);
  const container = document.getElementById("tableList");
  container.innerHTML = "";
  tables.forEach((t) => {
    const btn = document.createElement("button");
    btn.className = `table-btn ${t.status}`;
    btn.textContent = `طاولة ${t.table_number} ${t.capacity} مقاعد`;
    btn.addEventListener("click", () => selectTable(t, btn));
    container.appendChild(btn);
  });
}

// Load branches for the signed-in user's restaurant (managers only; cashiers get 403 and we hide the selector).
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
  select.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = (window.RManI18n && window.RManI18n.t) ? window.RManI18n.t("branch_select") : "اختر فرعاً";
  select.appendChild(placeholder);
  branches.filter((b) => b.is_active !== false).forEach((b) => {
    const opt = document.createElement("option");
    opt.value = b.id;
    opt.textContent = b.name;
    select.appendChild(opt);
  });
  try {
    const stored = localStorage.getItem("rman-branch");
    if (stored && branches.some((b) => b.id === stored)) {
      select.value = stored;
      currentBranch = stored;
    }
  } catch (e) {
    /* ignore */
  }
  if (section) section.style.display = "block";
}

if (document.getElementById("branchSelect")) {
  document.getElementById("branchSelect").addEventListener("change", (e) => {
    currentBranch = e.target.value || null;
    try { localStorage.setItem("rman-branch", currentBranch || ""); } catch (err) { /* ignore */ }
  });
}

// Select table
function selectTable(table, btn) {
  currentTable = table.id;
  document.querySelectorAll(".table-btn").forEach((b) => {
    b.classList.remove("selected");
  });
  btn.classList.add("selected");
  document.getElementById("menuSection").style.display = "block";
  document.getElementById("orderSection").style.display = "none";
  orderItems = [];
  renderOrder();
  clearStatus();
  loadMenu();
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
      showStatus(`فشل تحميل القائمة: ${err.message}`);
      return;
    }
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      showStatus(`فشل تحميل القائمة: ${await parseError(res)}`);
      return;
    }
    const data = await res.json();
    categories = Array.isArray(data) ? data : (data?.categories || []);
  }

  displayedMenuCategories = categories;
  renderMenu(categories);
  document.getElementById("menuSection").style.display = "block";
}

// Render the category/item buttons for a loaded catalog.
function renderMenu(categories) {
  const container = document.getElementById("menuList");
  container.innerHTML = "";
  categories.forEach((cat) => {
    const catDiv = document.createElement("div");
    catDiv.innerHTML = `<div><strong>${cat.name}</strong></div>`;
    container.appendChild(catDiv);
    (cat.items || []).forEach((mi) => {
      const soldOut = mi.is_available === false;
      const el = document.createElement("div");
      el.className = soldOut ? "menu-item sold-out" : "menu-item";
      el.textContent = soldOut
        ? `${mi.name} — نفدت`
        : `${mi.name} — ${Number(mi.price).toFixed(2)} ريال`;
      if (soldOut) {
        // Shown, not hidden: the cashier must be able to tell a customer it is
        // finished rather than say the item does not exist.
        el.setAttribute("aria-disabled", "true");
        return container.appendChild(el);
      }
      el.addEventListener("click", () => addItemToOrder(mi));
      container.appendChild(el);
    });
  });
}

// Add item to order
function addItemToOrder(item) {
  if (item.is_available === false) {
    showStatus(`${item.name} نفد — لا يمكن إضافته.`);
    return;
  }
  const exists = orderItems.find((i) => i.id === item.id);
  if (exists) {
    exists.quantity += 1;
  } else {
    orderItems.push({ ...item, quantity: 1 });
  }
  document.getElementById("orderSection").style.display = "block";
  renderOrder();
}

// Remove item
function removeItem(id) {
  orderItems = orderItems.filter((i) => i.id !== id);
  if (orderItems.length === 0) {
    document.getElementById("orderSection").style.display = "none";
  }
  renderOrder();
}

// Render order UI
function renderOrder() {
  const container = document.getElementById("orderList");
  const payBtn = document.getElementById("payBtn");

  let subtotal = 0;

  container.innerHTML = "";
  orderItems.forEach((it) => {
    const lineTotal = Number(it.quantity) * Number(it.price || 0);
    subtotal += lineTotal;

    const div = document.createElement("div");
    div.className = "menu-item";
    div.innerHTML = `
      ${it.name} × ${it.quantity} = ${lineTotal.toFixed(2)} ريال
      <button class="btn-small" data-remove="${it.id}">حذف</button>
    `;
    container.appendChild(div);
  });

  container.querySelectorAll("[data-remove]").forEach((btn) => {
    btn.addEventListener("click", () => removeItem(btn.dataset.remove));
  });

  const tax = subtotal * 0.15;
  const grandTotal = subtotal + tax;

  document.getElementById("subtotal").textContent = subtotal.toFixed(2);
  document.getElementById("discount").textContent = "0.00";
  document.getElementById("tax").textContent = tax.toFixed(2);
  document.getElementById("grandTotal").textContent = grandTotal.toFixed(2);

  payBtn.disabled = orderItems.length === 0 || !currentTable;
}

// Reset POS state after a completed/queued checkout.
function resetOrderUI() {
  orderItems = [];
  currentTable = null;
  document.getElementById("menuSection").style.display = "none";
  document.getElementById("orderSection").style.display = "none";
  renderOrder();
}

// Pay order
/** Save one offline checkout. The key makes re-enqueue of the same sale a refresh, not a twin. */
function queueOfflineCheckout(idempotencyKey, grandTotal) {
  const result = offlineQueue.enqueueCheckout({
    clientUuid: idempotencyKey,
    currentTable,
    branch_id: currentBranch,
    orderItems: orderItems.map((it) => ({ ...it })),
    grandTotal,
    idempotencyKey,
  });
  if (result && result.ok === false) {
    showStatus("قائمة الطلبات غير المتصلة ممتلئة — أعد الاتصال وزامن قبل بيع جديد.", "error");
  }
  return result;
}

async function payOrder() {
  if (!currentTable || orderItems.length === 0) {
    showStatus("اختر طاولة وأضف أصنافاً قبل الدفع.");
    return;
  }

  const payBtn = document.getElementById("payBtn");
  payBtn.disabled = true;
  clearStatus();

  const grandTotal = Number(document.getElementById("grandTotal").textContent);
  const idempotencyKey = "co-" + Date.now() + "-" + Math.random().toString(36).slice(2);

  if (!navigator.onLine) {
    queueOfflineCheckout(idempotencyKey, grandTotal);
    showStatus("أنت غير متصل — تم حفظ الطلب للمزامنة لاحقاً.", "success");
    resetOrderUI();
    await loadTables();
    payBtn.disabled = true;
    return;
  }

  // 1. Create the order.
  let orderId;
  try {
    const res = await fetch("/api/orders", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        table_id: currentTable,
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
      showStatus(`فشل إنشاء الطلب: ${await parseError(res)}`);
      payBtn.disabled = false;
      return;
    }
    const data = await res.json();
    orderId = data?.order?.id;
    if (!orderId) {
      showStatus("استجابة غير متوقعة من الخادم (لا يوجد معرّف طلب).");
      payBtn.disabled = false;
      return;
    }
  } catch (err) {
    queueOfflineCheckout(idempotencyKey, grandTotal);
    showStatus("فشل الاتصال — تم حفظ الطلب للمزامنة لاحقاً.", "error");
    resetOrderUI();
    await loadTables();
    payBtn.disabled = true;
    return;
  }

  // 2. Record the payment.
  try {
    const res = await fetch(`/api/orders/${orderId}/payments`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        amount: grandTotal,
        payment_method: "cash",
        idempotency_key: idempotencyKey + "-pay",
      }),
    });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      showStatus(`فشل تسجيل الدفع: ${await parseError(res)}`);
      payBtn.disabled = false;
      return;
    }
  } catch (err) {
    queueOfflineCheckout(idempotencyKey, grandTotal);
    showStatus("فشل الاتصال — تم حفظ الطلب للمزامنة لاحقاً.", "error");
    resetOrderUI();
    await loadTables();
    payBtn.disabled = true;
    return;
  }

  // 3. Free the table.
  try {
    const res = await fetch(`/api/tables/${currentTable}`, {
      method: "PATCH",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ status: "free" }),
    });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      // Payment succeeded; table status is secondary but surface the issue.
      showStatus(`تم الدفع، لكن فشل تحديث حالة الطاولة: ${await parseError(res)}`, "error");
    }
  } catch (err) {
    showStatus(`تم الدفع، لكن فشل تحديث حالة الطاولة: ${err.message}`, "error");
  }

  showStatus("تم الدفع بنجاح.", "success");
  resetOrderUI();
  await loadTables();
  payBtn.disabled = true;
}

document.getElementById("payBtn").addEventListener("click", payOrder);

// A queued sale in the shape the batch endpoint expects. `expected_unit_price`
// is what the cashier saw, so a reprice during the outage comes back as a
// warning instead of a silently different total.
function toSyncOrder(payload) {
  const tableId = payload.currentTable || null;
  return {
    client_uuid: payload.clientUuid,
    table_id: tableId,
    branch_id: payload.branch_id || null,
    order_type: tableId ? "dine_in" : "takeaway",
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

  for (const entry of entries) {
    const result = results.get(entry.client_uuid);
    if (!result) {
      outcomes.push({ client_uuid: entry.client_uuid, ok: false, error: "no result from server" });
      continue;
    }
    if (result.status === "conflict") {
      outcomes.push({
        client_uuid: entry.client_uuid,
        ok: false,
        permanent: true,
        error: result.message || "rejected by server",
      });
      continue;
    }
    try {
      await settleSyncedOrder(entry, result);
      outcomes.push({ client_uuid: entry.client_uuid, ok: true });
    } catch (err) {
      outcomes.push({ client_uuid: entry.client_uuid, ok: false, status: err.status, error: err.message });
    }
  }

  return outcomes;
}

offlineQueue.setBatchProcessor(processBatch);
if (navigator.onLine) offlineQueue.sync();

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
      showStatus(`${inOrder.name} نفد الآن — أزله من الطلب قبل الدفع.`);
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
loadBranches().catch((err) => showStatus(err.message));

// Sales the server rejected during a replay are parked in the queue, not
// deleted; the cashier has to know before the shift closes.
const strandedOfflineSales = offlineQueue.getFailed();
if (strandedOfflineSales.length > 0) {
  showStatus(
    `تحذير: ${strandedOfflineSales.length} عملية بيع غير متصلة رُفضت من الخادم ولم تُسجّل — راجعها قبل إغلاق الوردية.`,
    "error"
  );
}
