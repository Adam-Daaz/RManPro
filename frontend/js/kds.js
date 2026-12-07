"use strict";

let selectedStation = "all";
function setStation(station) {
  selectedStation = station;
  loadOrders();
}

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

function t(key, params) {
  return window.RManI18n && window.RManI18n.t ? window.RManI18n.t(key, params) : key;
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

async function recallOrder(orderId) {
  try {
    const res = await fetch(`/api/orders/${orderId}/status`, {
      method: "PATCH",
      headers: { ...authHeaders({ "Content-Type": "application/json" }) },
      body: JSON.stringify({ status: "preparing", source: "kds_recall" }),
    });
    if (handleUnauthorized(res)) return;
    if (res.ok) loadOrders();
  } catch (err) {
    /* ignore */
  }
}

function statusLabel(status) {
  return window.RManI18n && window.RManI18n.statusLabel
    ? window.RManI18n.statusLabel(status)
    : status;
}
const statusColors = {
  pending: "#6b7280",
  confirmed: "#9ca3af",
  preparing: "#f59e0b",
  ready: "#10b981",
  served: "#8b5cf6",
  paid: "#6366f1",
};

async function loadOrders() {
  if (!localStorage.getItem("access_token")) {
    window.location.href = "/login.html";
    return;
  }
  let res;
  try {
    res = await fetch("/api/orders", { headers: authHeaders() });
  } catch (err) {
    return;
  }
  if (handleUnauthorized(res)) return;
  if (!res.ok) return;
  const data = await res.json();
  const allOrders = data.orders || [];
  const stations = Array.from(new Set(allOrders.flatMap((o) => (o.items || []).map((i) => i.station || "kitchen"))));
  const filter = document.getElementById("stationFilter");
  if (filter) {
    const buttons = ["all", ...stations];
    filter.innerHTML = buttons
      .map(
        (s) =>
          `<button onclick="setStation('${s}')" style="padding:0.35rem 0.7rem;border:1px solid #d1d5db;border-radius:4px;background:${selectedStation === s ? "#111827" : "#fff"};color:${selectedStation === s ? "#fff" : "#111"};cursor:pointer;font-size:0.85rem">${s === "all" ? (t("all_stations") || "All") : s}</button>`
      )
      .join("");
  }
  const orders = selectedStation === "all"
    ? allOrders
    : allOrders.filter((o) => (o.items || []).some((i) => (i.station || "kitchen") === selectedStation));
  const container = document.getElementById("ordersList");

  if (orders.length === 0) {
    container.innerHTML = `<div class="no-orders" data-i18n="no_orders_now">${t("no_orders_now")}</div>`;
    return;
  }

  // Group orders by status
  const groups = {};
  orders.forEach((o) => {
    if (!groups[o.status]) groups[o.status] = [];
    groups[o.status].push(o);
  });

  const statusOrder = ["pending", "confirmed", "preparing", "ready", "served", "paid"];
  let html = "";
  statusOrder.forEach((status) => {
    const group = groups[status];
    if (!group || group.length === 0) return;
    html += `<div class="status-group" style="margin-bottom:1rem">
      <h3 style="color:${statusColors[status] || "#111"};margin:0.5rem 0">${statusLabel(status)}</h3>`;
    group.forEach((order) => {
      const itemsHtml = (order.items || [])
        .map(
          (it) =>
            `<div class="order-item"><span>${it.name || t("item_fallback")}</span><span class="order-item-qty">${t("item_unit", { qty: it.quantity || 1 })}</span></div>`
        )
        .join("");
      const overdue = isOverdue(order);
      const age = ageMinutes(order);
      const recallBtn = (status === "ready" || status === "served")
        ? `<button onclick="recallOrder('${order.id}')" style="margin-top:0.5rem;padding:0.3rem 0.6rem;background:#dc2626;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:0.8rem">${t("recall") || "Recall"}</button>`
        : "";
      html += `<div class="order-card ${status}${overdue ? " sla-overdue" : ""}" style="border-color: ${overdue ? "#dc2626" : statusColors[status] || "#e5e7eb"};${overdue ? "box-shadow:0 0 0 2px #fecaca" : ""}">
        <div class="order-header">
          <span class="order-id">${t("order_no", { id: order.id })}</span>
          <span class="order-status">${statusLabel(status)}</span>
          <span style="margin-inline-start:auto;font-size:0.75rem;color:${overdue ? "#dc2626" : "#6b7280"}">${age}m</span>
        </div>
        <div class="order-items">${itemsHtml || `<div class="order-item"><span>${t("items_none")}</span></div>`}</div>
        ${recallBtn}
      </div>`;
    });
    html += `</div>`;
  });

  container.innerHTML = html;
}

// Initial load
loadOrders();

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
    loadOrders();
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
async function refreshPrintHealth() {
  try {
    const res = await fetch("/api/print/health", { headers: authHeaders() });
    if (!res.ok) return;
    const health = await res.json();
    let banner = document.getElementById("printWarning");
    if (!health.needs_attention) {
      if (banner) banner.remove();
      return;
    }
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "printWarning";
      banner.style.cssText =
        "position:fixed;left:0;right:0;top:0;z-index:9999;background:#b91c1c;color:#fff;padding:8px 12px;font:600 14px system-ui,sans-serif;text-align:center";
      document.body.prepend(banner);
    }
    banner.textContent = t("print_alert_kds", { failed: health.failed });
  } catch (err) {
    /* offline: the order list already shows its own state */
  }
}
setInterval(refreshPrintHealth, 30000);
refreshPrintHealth();

// Slow fallback poll in case the socket drops.
setInterval(loadOrders, 60000);

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    loadOrders();
    refreshPrintHealth();
  });
}