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

async function fetchJson(path) {
  try {
    const res = await fetch(path, { headers: authHeaders() });
    if (handleUnauthorized(res)) return null;
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    return null;
  }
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

// ---- reports ----
const paymentLabels = {
  cash: "نقد",
  card: "شبكة",
  credit_card: "بطاقة",
  transfer: "تحويل",
  mada: "مدى",
  wallet: "محفظة",
};

function setMetric(id, value) {
  document.getElementById(id).querySelector(".metric-value").textContent = value;
}

async function loadReports() {
  const period = document.getElementById("reportPeriod").value;
  const [kpiData, topData, payData, salesData] = await Promise.all([
    fetchJson(`/api/reports/kpis?period=${period}`),
    fetchJson("/api/reports/top-items?limit=5"),
    fetchJson("/api/reports/payment-breakdown"),
    fetchJson("/api/reports/sales?group=day"),
  ]);

  const k = kpiData && kpiData.kpis;
  if (k) {
    setMetric("reportRevenue", Number(k.revenue).toFixed(2));
    setMetric("reportOrders", k.orders_count);
    setMetric("reportAvg", Number(k.avg_order).toFixed(2));
    setMetric("reportNewCustomers", k.new_customers);
    setMetric("reportProfit", Number(k.gross_profit).toFixed(2));
    document.getElementById("reportRange").textContent = `من ${kpiData.from} إلى ${kpiData.to}`;
  }

  const topContainer = document.getElementById("topItemsList");
  const topItems = (topData && topData.items) || [];
  topContainer.innerHTML = topItems.length
    ? topItems
        .map(
          (item) => `<div class="list-row">
            <span>${escapeHtml(item.name)}</span>
            <span class="muted">${item.qty_sold} × — ${Number(item.revenue).toFixed(2)}</span>
          </div>`
        )
        .join("")
    : '<div class="muted" style="font-size:0.85rem">لا توجد مبيعات</div>';

  const payContainer = document.getElementById("paymentBreakdownList");
  const breakdown = (payData && payData.breakdown) || [];
  payContainer.innerHTML = breakdown.length
    ? breakdown
        .map(
          (row) => `<div class="list-row">
            <span>${escapeHtml(paymentLabels[row.method] || row.method)}</span>
            <span class="muted">${row.count} دفعة — ${Number(row.total).toFixed(2)}</span>
          </div>`
        )
        .join("")
    : '<div class="muted" style="font-size:0.85rem">لا توجد مدفوعات</div>';

  const salesContainer = document.getElementById("salesList");
  const series = ((salesData && salesData.series) || []).slice(-10).reverse();
  salesContainer.innerHTML = series.length
    ? series
        .map(
          (row) => `<div class="list-row">
            <span>${escapeHtml(String(row.bucket).slice(0, 10))}</span>
            <span class="muted">${row.orders_count} طلب — ${Number(row.revenue).toFixed(2)}</span>
          </div>`
        )
        .join("")
    : '<div class="muted" style="font-size:0.85rem">لا توجد مبيعات</div>';
}

// ---- staff ----
const roleLabels = {
  admin: "مدير عام",
  manager: "مدير",
  cashier: "كاشير",
  waiter: "نادل",
  chef: "شيف",
  driver: "سائق",
};

let staffMembers = [];

function showStaffMsg(text, isError) {
  const el = document.getElementById("staffMsg");
  el.textContent = text;
  el.className = `alert show ${isError ? "alert-error" : "alert-success"}`;
  el.style.display = "block";
  clearTimeout(showStaffMsg.timer);
  showStaffMsg.timer = setTimeout(() => {
    el.style.display = "none";
  }, 4000);
}

function renderStaff() {
  const container = document.getElementById("staffList");
  if (staffMembers.length === 0) {
    container.innerHTML = '<div class="muted" style="font-size:0.85rem">لا يوجد موظفون</div>';
  } else {
    container.innerHTML = staffMembers
      .map(
        (member) => `<div class="staff-row">
          <span class="grow ${member.is_active ? "" : "inactive"}">${escapeHtml(member.name)}</span>
          <span class="role-chip">${escapeHtml(roleLabels[member.role] || member.role)}</span>
          <span class="muted">${escapeHtml(member.phone)}</span>
          <span class="muted">${member.monthly_salary ? Number(member.monthly_salary).toFixed(2) : "—"}</span>
          ${member.is_active ? `<button class="btn btn-sm btn-danger" data-action="deactivate" data-staff-id="${escapeHtml(member.id)}">تعطيل</button>` : '<span class="muted">معطّل</span>'}
        </div>`
      )
      .join("");
  }

  const select = document.getElementById("scheduleStaff");
  const active = staffMembers.filter((member) => member.is_active);
  select.innerHTML = active
    .map((member) => `<option value="${escapeHtml(member.id)}">${escapeHtml(member.name)}</option>`)
    .join("");
}

async function loadStaff() {
  const data = await fetchJson("/api/staff");
  staffMembers = (data && data.staff) || [];
  renderStaff();
}

async function loadSchedules() {
  const data = await fetchJson("/api/staff/schedules");
  const container = document.getElementById("scheduleList");
  const schedules = (data && data.schedules) || [];
  container.innerHTML = schedules.length
    ? schedules
        .map(
          (schedule) => `<div class="staff-row">
            <span class="grow">${escapeHtml(schedule.staff_name)}</span>
            <span>${escapeHtml(String(schedule.work_date).slice(0, 10))}</span>
            <span class="muted">${escapeHtml(String(schedule.start_time).slice(0, 5))} - ${escapeHtml(String(schedule.end_time).slice(0, 5))}</span>
            <button class="btn btn-sm btn-danger" data-action="delete-schedule" data-schedule-id="${escapeHtml(schedule.id)}">حذف</button>
          </div>`
        )
        .join("")
    : '<div class="muted" style="font-size:0.85rem">لا توجد ورديات مجدولة</div>';
}

async function loadPayroll() {
  const monthInput = document.getElementById("payrollMonth");
  if (!monthInput.value) {
    monthInput.value = new Date().toISOString().slice(0, 7);
  }
  const data = await fetchJson(`/api/staff/payroll?month=${encodeURIComponent(monthInput.value)}`);
  const container = document.getElementById("payrollList");
  const payroll = (data && data.payroll) || [];
  container.innerHTML = payroll.length
    ? payroll
        .map(
          (row) => `<div class="staff-row">
            <span class="grow">${escapeHtml(row.name)}</span>
            <span class="role-chip">${escapeHtml(roleLabels[row.role] || row.role)}</span>
            <span class="muted">${row.days_present} يوم — ${Number(row.hours_worked).toFixed(1)} ساعة</span>
            <span>${row.monthly_salary ? Number(row.monthly_salary).toFixed(2) : "—"}</span>
          </div>`
        )
        .join("")
    : '<div class="muted" style="font-size:0.85rem">لا توجد بيانات رواتب</div>';
}

function initStaff() {
  document.getElementById("staffCard").style.display = "block";
  loadStaff();
  loadSchedules();
  loadPayroll();

  document.getElementById("staffForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target;
    const raw = Object.fromEntries(new FormData(form).entries());
    const body = { name: raw.name, phone: raw.phone, role: raw.role };
    if (raw.password) body.password = raw.password;
    if (raw.pin) body.pin = raw.pin;
    if (raw.monthly_salary) body.monthly_salary = Number(raw.monthly_salary);
    if (!body.password && !body.pin) {
      showStaffMsg("أدخل كلمة مرور أو رمز PIN", true);
      return;
    }
    try {
      const res = await fetch("/api/staff", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      });
      if (handleUnauthorized(res)) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showStaffMsg(data.error?.message || "فشل إضافة الموظف", true);
        return;
      }
      showStaffMsg("تمت إضافة الموظف");
      form.reset();
      loadStaff();
    } catch (err) {
      showStaffMsg("تعذر الاتصال بالخادم", true);
    }
  });

  document.getElementById("scheduleForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target;
    const body = Object.fromEntries(new FormData(form).entries());
    try {
      const res = await fetch("/api/staff/schedules", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      });
      if (handleUnauthorized(res)) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showStaffMsg(data.error?.message || "فشل إضافة الوردية", true);
        return;
      }
      showStaffMsg("تمت إضافة الوردية");
      form.reset();
      loadSchedules();
    } catch (err) {
      showStaffMsg("تعذر الاتصال بالخادم", true);
    }
  });

  document.getElementById("payrollBtn").addEventListener("click", loadPayroll);

  document.getElementById("staffList").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action='deactivate']");
    if (!button) return;
    if (!confirm("تعطيل هذا الموظف؟")) return;
    try {
      const res = await fetch(`/api/staff/${button.dataset.staffId}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (handleUnauthorized(res)) return;
      if (!res.ok) {
        showStaffMsg("فشل تعطيل الموظف", true);
        return;
      }
      showStaffMsg("تم تعطيل الموظف");
      loadStaff();
    } catch (err) {
      showStaffMsg("تعذر الاتصال بالخادم", true);
    }
  });

  document.getElementById("scheduleList").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action='delete-schedule']");
    if (!button) return;
    if (!confirm("حذف هذه الوردية؟")) return;
    try {
      const res = await fetch(`/api/staff/schedules/${button.dataset.scheduleId}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (handleUnauthorized(res)) return;
      if (!res.ok) {
        showStaffMsg("فشل حذف الوردية", true);
        return;
      }
      showStaffMsg("تم حذف الوردية");
      loadSchedules();
    } catch (err) {
      showStaffMsg("تعذر الاتصال بالخادم", true);
    }
  });
}

// ---- branches ----
let branches = [];

function renderBranches() {
  const container = document.getElementById("branchList");
  if (!container) return;
  if (branches.length === 0) {
    container.innerHTML = '<div class="muted" style="font-size:0.85rem">لا توجد فروع</div>';
    return;
  }
  container.innerHTML = branches
    .map(
      (b) => `<div class="staff-row">
        <span class="grow">${escapeHtml(b.name)}</span>
        <span class="role-chip">${b.is_active ? "نشط" : "معطّل"}</span>
        <button class="btn btn-sm" data-action="toggle-branch" data-branch-id="${escapeHtml(b.id)}" data-active="${b.is_active}">${b.is_active ? "تعطيل" : "تفعيل"}</button>
      </div>`
    )
    .join("");
}

async function loadBranches() {
  const data = await fetchJson("/api/branches");
  branches = (data && data.branches) || [];
  renderBranches();
  loadByBranch();
}

async function loadByBranch() {
  const container = document.getElementById("byBranchList");
  if (!container) return;
  const data = await fetchJson("/api/reports/by-branch");
  const rows = (data && data.branches) || [];
  container.innerHTML = rows.length
    ? rows
        .map(
          (r) => `<div class="list-row">
            <span>${escapeHtml(r.branch_name || r.name || r.branch_id || "")}</span>
            <span class="muted">${r.orders_count || 0} طلب — ${Number(r.revenue || 0).toFixed(2)}</span>
          </div>`
        )
        .join("")
    : '<div class="muted" style="font-size:0.85rem">لا توجد بيانات</div>';
}

function initBranches() {
  const card = document.getElementById("branchesCard");
  if (card) card.style.display = "block";
  loadBranches();

  const form = document.getElementById("branchForm");
  if (form) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const raw = Object.fromEntries(new FormData(form).entries());
      try {
        const res = await fetch("/api/branches", {
          method: "POST",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ name: raw.name }),
        });
        if (handleUnauthorized(res)) return;
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showStaffMsg(data.error?.message || "فشل إضافة الفرع", true);
          return;
        }
        form.reset();
        loadBranches();
      } catch (err) {
        showStaffMsg("تعذر الاتصال بالخادم", true);
      }
    });
  }

  const list = document.getElementById("branchList");
  if (list) {
    list.addEventListener("click", async (event) => {
      const button = event.target.closest("button[data-action='toggle-branch']");
      if (!button) return;
      const id = button.dataset.branchId;
      const active = button.dataset.active === "true";
      try {
        const res = await fetch(`/api/branches/${id}`, {
          method: "PATCH",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ is_active: !active }),
        });
        if (handleUnauthorized(res)) return;
        if (!res.ok) {
          showStaffMsg("فشل تحديث الفرع", true);
          return;
        }
        loadBranches();
      } catch (err) {
        showStaffMsg("تعذر الاتصال بالخادم", true);
      }
    });
  }
}

// Initial load
loadDashboard();
loadReports();
document.getElementById("reportPeriod").addEventListener("change", loadReports);

const user = currentUser();
if (user && (user.role === "manager" || user.role === "admin")) {
  initStaff();
  initBranches();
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

// Printer health: failed or stuck jobs must reach the manager's screen.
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
    banner.textContent = `تنبيه طباعة: ${health.failed} مهمة فاشلة و${health.queued} في الانتظار`;
  } catch (err) {
    /* offline */
  }
}
setInterval(refreshPrintHealth, 30000);
refreshPrintHealth();

// Slow fallback poll in case the socket drops.
setInterval(loadDashboard, 60000);
