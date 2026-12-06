"use strict";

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

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => {
    const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return map[ch];
  });
}

function t(key, params) {
  return window.RManI18n && window.RManI18n.t ? window.RManI18n.t(key, params) : key;
}

function statusLabel(status) {
  return window.RManI18n && window.RManI18n.statusLabel
    ? window.RManI18n.statusLabel(status)
    : status;
}

function paymentLabel(status) {
  return window.RManI18n && window.RManI18n.paymentLabel
    ? window.RManI18n.paymentLabel(status)
    : status;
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

async function loadOrders() {
  if (!localStorage.getItem("access_token")) {
    window.location.href = "/login.html";
    return;
  }
  let res;
  try {
    res = await fetch("/api/delivery/my-orders", { headers: authHeaders() });
  } catch (err) {
    return;
  }
  if (handleUnauthorized(res)) return;
  if (!res.ok) return;
  const data = await res.json();
  const orders = data.orders || [];
  const container = document.getElementById("ordersList");

  if (orders.length === 0) {
    container.innerHTML = `<div class="empty">${t("no_deliveries")}</div>`;
    return;
  }

  container.innerHTML = orders
    .map((order) => {
      const canStart = ["pending", "confirmed", "preparing", "ready"].includes(order.status);
      let actions = "";
      if (canStart) {
        actions = `<button class="btn" data-action="status" data-order-id="${escapeHtml(order.id)}" data-status="out_for_delivery">${escapeHtml(t("start_delivery"))}</button>`;
      } else if (order.status === "out_for_delivery") {
        actions = `
          <button class="btn btn-success" data-action="status" data-order-id="${escapeHtml(order.id)}" data-status="delivered">${escapeHtml(t("mark_delivered"))}</button>
          <button class="btn btn-danger" data-action="status" data-order-id="${escapeHtml(order.id)}" data-status="failed">${escapeHtml(t("fail_delivery"))}</button>`;
      }

      return `<div class="order-card ${escapeHtml(order.status)}">
        <div class="order-head">
          <span class="order-title">${escapeHtml(t("order_no", { id: order.order_number || order.id }))}</span>
          <span class="status ${escapeHtml(order.status)}">${escapeHtml(statusLabel(order.status))}</span>
        </div>
        <div class="line">${escapeHtml(order.customer_name || t("customer_fallback"))} <span class="muted">${escapeHtml(paymentLabel(order.payment_status) || "")}</span></div>
        <div class="line">${escapeHtml(order.delivery_address || t("no_address"))}</div>
        ${order.customer_phone ? `<div class="line"><a href="tel:${escapeHtml(order.customer_phone)}">${escapeHtml(order.customer_phone)}</a></div>` : ""}
        <div class="line"><span class="muted">${escapeHtml(t("total_label"))}</span> ${Number(order.grand_total || 0).toFixed(2)} <span class="muted">| ${escapeHtml(t("delivery_fee_label"))}</span> ${Number(order.delivery_fee || 0).toFixed(2)}</div>
        ${actions ? `<div class="actions">${actions}</div>` : ""}
      </div>`;
    })
    .join("");
}

document.getElementById("ordersList").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action='status']");
  if (!button) return;
  const { orderId, status } = button.dataset;
  button.disabled = true;
  try {
    const res = await fetch(`/api/delivery/${orderId}/status`, {
      method: "PATCH",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ status }),
    });
    if (handleUnauthorized(res)) return;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showMsg(data.error?.message || t("status_update_fail"), true);
    } else {
      showMsg(t("status_updated"));
      loadOrders();
    }
  } catch (err) {
    showMsg(t("conn_error"), true);
  } finally {
    button.disabled = false;
  }
});

document.getElementById("refreshBtn").addEventListener("click", loadOrders);

// Role-based access is enforced once by the page guard in nav.js.
if (!currentUser()) {
  window.location.href = "/login.html";
} else {
  loadOrders();
}

// Live updates over WebSocket (server pushes on order changes).
function connectWs() {
  const token = localStorage.getItem("access_token");
  if (!token) return;
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  // The token travels as a subprotocol, not in the URL (URLs end up in logs
  // and history). JWT characters are valid in a protocol token.
  const socket = new WebSocket(`${proto}//${location.host}/ws`, ["rman.v1", `bearer.${token}`]);
  socket.onmessage = () => loadOrders();
  socket.onclose = (e) => {
    if (e.code === 4401) {
      localStorage.removeItem("access_token");
      window.location.href = "/login.html";
      return;
    }
    setTimeout(connectWs, 5000);
  };
}
connectWs();

// Slow fallback poll in case the socket drops.
setInterval(loadOrders, 60000);

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => loadOrders());
}
