"use strict";

let currentTable = null;
let orderItems = [];

// Every /api call needs the bearer token stored by login.js.
function authHeaders(extra = {}) {
  const token = localStorage.getItem("access_token");
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

function showError(message) {
  console.error(message);
}

// Load tables
async function loadTables() {
  let res;
  try {
    res = await fetch("/api/tables", { headers: authHeaders() });
  } catch (err) {
    showError(`failed to load tables: ${err.message}`);
    return;
  }
  if (!res.ok) {
    showError(`failed to load tables: ${res.status}`);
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
    b.classList.remove("free", "occupied");
  });
  btn.classList.add(table.status === "free" ? "free" : "occupied");
  document.getElementById("menuSection").style.display = "block";
  loadMenu();
}

// Load menu items
async function loadMenu() {
  let res;
  try {
    res = await fetch("/api/menu", { headers: authHeaders() });
  } catch (err) {
    showError(`failed to load menu: ${err.message}`);
    return;
  }
  if (!res.ok) {
    showError(`failed to load menu: ${res.status}`);
    return;
  }
  const data = await res.json();
  const categories = Array.isArray(data) ? data : (data?.categories || []);
  const container = document.getElementById("menuList");
  container.innerHTML = "";
  categories.forEach((cat) => {
    const catDiv = document.createElement("div");
    catDiv.innerHTML = `<div><strong>${cat.name}</strong></div>`;
    container.appendChild(catDiv);
    (cat.items || []).forEach((mi) => {
      const el = document.createElement("div");
      el.className = "menu-item";
      el.textContent = `${mi.name} — ${mi.price} ريال`;
      el.addEventListener("click", () => addItemToOrder(mi));
      container.appendChild(el);
    });
  });
  document.getElementById("menuSection").style.display = "block";
}

// Add item to order
function addItemToOrder(item) {
  const exists = orderItems.find((i) => i.id === item.id);
  if (exists) {
    exists.quantity += 1;
  } else {
    orderItems.push({ ...item, quantity: 1 });
  }
  renderOrder();
}

// Remove item
function removeItem(id) {
  orderItems = orderItems.filter((i) => i.id !== id);
  renderOrder();
}

// Render order UI
function renderOrder() {
  const container = document.getElementById("orderList");
  const payBtn = document.getElementById("payBtn");

  let subtotal = 0;
  let discount = 0;
  let tax = 0;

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

  // calculate discount/tax (simple: 0 for now, can be enhanced)
  tax = subtotal * 0.15; // 15% tax estimate

  document.getElementById("subtotal").textContent = subtotal.toFixed(2);
  document.getElementById("discount").textContent = discount.toFixed(2);
  document.getElementById("tax").textContent = tax.toFixed(2);
  document.getElementById("grandTotal").textContent = (subtotal - discount + tax).toFixed(2);

  payBtn.disabled = orderItems.length === 0;
}

// Pay order
async function payOrder() {
  const res = await fetch("/api/orders/:id/pay", {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      amount: Number(document.getElementById("grandTotal").textContent),
      payment_method: "cash",
    }),
  });
  const data = await res.json();
  if (res.ok) {
    alert("تم الدفع successfully");
    orderItems = [];
    renderOrder();
    loadTables();
  } else {
    alert(data.error?.message || "فشل الدفع");
  }
}

document.getElementById("payBtn").addEventListener("click", payOrder);

// Init
loadTables().catch((err) => showError(err.message));
