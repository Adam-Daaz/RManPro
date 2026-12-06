"use strict";

let currentTable = null;
let orderItems = [];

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
      if (mi.is_available === false) return;
      const el = document.createElement("div");
      el.className = "menu-item";
      el.textContent = `${mi.name} — ${Number(mi.price).toFixed(2)} ريال`;
      el.addEventListener("click", () => addItemToOrder(mi));
      container.appendChild(el);
    });
  });
}

// Add item to order
function addItemToOrder(item) {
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

// Replay a queued checkout against the server (idempotent).
async function processCheckout(payload) {
  const { currentTable: tableId, orderItems: items, grandTotal, idempotencyKey } = payload;
  const res = await fetch("/api/orders", {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      table_id: tableId,
      items: items.map((it) => ({
        menu_item_id: it.id,
        quantity: it.quantity,
        unit_price: Number(it.price || 0),
      })),
      idempotency_key: idempotencyKey,
    }),
  });
  if (!res.ok) {
    const err = new Error(`order failed: ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const orderId = data?.order?.id;
  if (!orderId) throw new Error("no order id");

  const res2 = await fetch(`/api/orders/${orderId}/payments`, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      amount: grandTotal,
      payment_method: "cash",
      idempotency_key: idempotencyKey + "-pay",
    }),
  });
  if (!res2.ok) {
    const err = new Error(`payment failed: ${res2.status}`);
    err.status = res2.status;
    throw err;
  }

  await fetch(`/api/tables/${tableId}`, {
    method: "PATCH",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ status: "free" }),
  }).catch(() => {});
}

offlineQueue.setCheckoutProcessor(processCheckout);
if (navigator.onLine) offlineQueue.sync();

// Init
loadTables().catch((err) => showStatus(err.message));

// Sales the server rejected during a replay are parked in the queue, not
// deleted; the cashier has to know before the shift closes.
const strandedOfflineSales = offlineQueue.getFailed();
if (strandedOfflineSales.length > 0) {
  showStatus(
    `تحذير: ${strandedOfflineSales.length} عملية بيع غير متصلة رُفضت من الخادم ولم تُسجّل — راجعها قبل إغلاق الوردية.`,
    "error"
  );
}
