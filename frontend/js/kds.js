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

const statusLabels = {
  pending: "في انتظار التأكيد",
  confirmed: "مؤكد",
  preparing: "ينتهي التحضير",
  ready: "جاهز",
  served: "تم التقديم",
  paid: "مدفوع",
};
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
  const orders = data.orders || [];
  const container = document.getElementById("ordersList");

  if (orders.length === 0) {
    container.innerHTML = '<div class="no-orders">لا توجد طلبات حالياً</div>';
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
      <h3 style="color:${statusColors[status] || "#111"};margin:0.5rem 0">${statusLabels[status] || status}</h3>`;
    group.forEach((order) => {
      const itemsHtml = (order.items || [])
        .map(
          (it) =>
            `<div class="order-item"><span>${it.name || "صنف"}</span><span class="order-item-qty">${it.quantity || 1} وحدة</span></div>`
        )
        .join("");
      html += `<div class="order-card ${status}" style="border-color: ${statusColors[status] || "#e5e7eb"}">
        <div class="order-header">
          <span class="order-id">طلب #${order.id}</span>
          <span class="order-status">${statusLabels[status] || status}</span>
        </div>
        <div class="order-items">${itemsHtml || '<div class="order-item"><span>لا توجد أصناف</span></div>'}</div>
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
  socket.onmessage = () => loadOrders();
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
    banner.textContent = `تعذر طباعة ${health.failed} مهمة — راجع الطابعة قبل أن تفوتك تذكرة`;
  } catch (err) {
    /* offline: the order list already shows its own state */
  }
}
setInterval(refreshPrintHealth, 30000);
refreshPrintHealth();

// Slow fallback poll in case the socket drops.
setInterval(loadOrders, 60000);