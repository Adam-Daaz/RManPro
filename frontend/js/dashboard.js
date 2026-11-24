"use strict";

// Every /api call needs the bearer token stored by login.js.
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

async function loadDashboard() {
  if (!localStorage.getItem("access_token")) {
    window.location.href = "/login.html";
    return;
  }

  let overviewRes;
  try {
    overviewRes = await fetch("/api/dashboard/overview", { headers: authHeaders() });
  } catch (err) {
    console.error(err);
    return;
  }
  if (handleUnauthorized(overviewRes)) return;
  if (!overviewRes.ok) return;
  const data = await overviewRes.json();

  let recentRes;
  try {
    recentRes = await fetch("/api/dashboard/recent-orders", { headers: authHeaders() });
  } catch (err) {
    recentRes = null;
  }
  if (recentRes && handleUnauthorized(recentRes)) return;
  const recentData = recentRes && recentRes.ok ? await recentRes.json() : {};

  document.getElementById("lastUpdate").textContent = new Date().toLocaleTimeString();

  // metrics
  const m = data.metrics || {};
  document.getElementById("metricTotalOrders").querySelector(".metric-value").textContent =
    m.total_orders || 0;
  document.getElementById("metricRevenue").querySelector(".metric-value").textContent = Number(
    m.total_revenue || 0
  ).toFixed(2);
  document.getElementById("metricOpenShifts").querySelector(".metric-value").textContent =
    m.open_shifts || 0;
  document.getElementById("metricLowStock").querySelector(".metric-value").textContent =
    m.low_stock_alerts || 0;

  // low stock
  const alerts = data.low_stock_alerts || [];
  const alertsContainer = document.getElementById("lowStockList");
  if (alerts.length === 0) {
    alertsContainer.innerHTML =
      '<div class="alert alert-error" style="padding:1rem;font-size:0.9rem;">لا توجد تنبيهات</div>';
  } else {
    alertsContainer.innerHTML = alerts
      .map(
        (a) =>
          `<div style="padding:0.5rem;margin:0.2rem 0;border-radius:4;background:#fee2e2;border:1px solid #fecaca">
            <strong>${a.name}</strong>: ${a.current_stock} ${a.unit} (الحد الأدنى: ${a.minimum_stock})
          </div>`
      )
      .join("");
  }

  // shifts
  const shifts = data.shifts || [];
  const shiftsContainer = document.getElementById("shiftsList");
  if (shifts.length === 0) {
    shiftsContainer.innerHTML = '<div style="padding:1rem;color:#6b7280">لا توجد وردات</div>';
  } else {
    shiftsContainer.innerHTML = shifts
      .map(
        (s) =>
          `<div style="padding:0.5rem;border-bottom:1px solid #e5e7eb;margin:0.2rem 0">
            <strong>وردية ${s.id}</strong> - ${s.staff_name} ${s.staff_role || ""}
            <div style="font-size:0.8rem;margin-top:0.2rem">
              الافتتاحية: ${s.opening_cash} | المحصلة: ${s.counted_cash || 0} | الفرق: ${s.difference || 0}
            </div>
          </div>`
      )
      .join("");
  }

  // recent orders
  const orders = recentData.recent_orders || [];
  const ordersContainer = document.getElementById("recentOrdersList");
  if (orders.length === 0) {
    ordersContainer.innerHTML = '<div style="padding:1rem;color:#6b7280">لا توجد طلبات</div>';
  } else {
    ordersContainer.innerHTML = orders
      .map(
        (o) =>
          `<div style="padding:0.5rem;border-bottom:1px solid #e5e7eb;margin:0.2rem 0">
            طلب #${o.id} - طاولة ${o.table_id} - الحالة: ${o.status} - الدفع: ${o.payment_status || "non"}
            <div style="font-size:0.8rem;margin-top:0.2rem">الإجمالي: ${o.grand_total || 0}</div>
          </div>`
      )
      .join("");
  }
}

// Initial load
loadDashboard();

// Live updates over WebSocket (server pushes on order changes).
function connectWs() {
  const token = localStorage.getItem("access_token");
  if (!token) {
    window.location.href = "/login.html";
    return;
  }
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${proto}//${location.host}/ws?token=${encodeURIComponent(token)}`);
  socket.onmessage = () => loadDashboard();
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
setInterval(loadDashboard, 60000);
"}