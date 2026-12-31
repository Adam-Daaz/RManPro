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

function roleLabel(role) {
  return window.RManI18n && window.RManI18n.roleLabel ? window.RManI18n.roleLabel(role) : role;
}

function statusLabel(status) {
  if (!status) return "";
  return window.RManI18n && window.RManI18n.statusLabel
    ? window.RManI18n.statusLabel(status)
    : String(status);
}

function paymentLabel(method) {
  if (!method) return "";
  return window.RManI18n && window.RManI18n.paymentLabel
    ? window.RManI18n.paymentLabel(method)
    : String(method);
}

// The active report request can be cancelled when the period or branch changes,
// so a slow answer for the old filter cannot overwrite the new one.
let activeReportSignal = null;

async function fetchJson(path) {
  try {
    const options = { headers: authHeaders() };
    if (activeReportSignal) options.signal = activeReportSignal;
    const res = await fetch(path, options);
    if (handleUnauthorized(res)) return null;
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    return null;
  }
}

// Read-only plan line. Billing is manual, so this only reports the plan,
// status and expiry the platform operator set for the restaurant.
async function loadSubscription() {
  const box = document.getElementById("subscriptionInfo");
  if (!box) return;
  const data = await fetchJson("/api/settings/subscription");
  if (!data || (!data.plan && !data.status)) {
    box.textContent = "";
    return;
  }
  let text = t("subscription_info", { plan: data.plan || "", status: data.status || "" });
  if (data.expires_at) {
    text += " — " + t("subscription_expires", { date: new Date(data.expires_at).toLocaleDateString() });
  }
  box.textContent = text;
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

  document.getElementById("lastUpdate").textContent = window.RManUI
    ? window.RManUI.formatTime(new Date())
    : new Date().toLocaleTimeString();
  loadSubscription();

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
      `<div class="alert alert-error" style="padding:1rem;font-size:0.9rem;">${escapeHtml(t("no_alerts"))}</div>`;
  } else {
    alertsContainer.innerHTML = alerts
      .map(
        (a) =>
          `<div class="low-stock-row">
            ${escapeHtml(
              t("low_stock_line", {
                name: a.name,
                stock: a.current_stock,
                unit: a.unit,
                min: a.minimum_stock,
              })
            )}
          </div>`
      )
      .join("");
  }

  // shifts
  const shifts = data.shifts || [];
  const shiftsContainer = document.getElementById("shiftsList");
  if (shifts.length === 0) {
    shiftsContainer.innerHTML = `<div class="empty-line">${escapeHtml(t("no_shifts"))}</div>`;
  } else {
    shiftsContainer.innerHTML = shifts
      .map(
        (s) =>
          `<div style="padding:0.5rem;border-bottom:1px solid var(--border);margin:0.2rem 0">
            <strong>${escapeHtml(
              t("shift_line", { id: s.id, name: s.staff_name, role: roleLabel(s.staff_role) || "" })
            )}</strong>
            <div style="font-size:0.8rem;margin-top:0.2rem">
              ${escapeHtml(
                t("shift_cash_line", {
                  opening: s.opening_cash,
                  counted: s.counted_cash || 0,
                  difference: s.difference || 0,
                })
              )}
            </div>
          </div>`
      )
      .join("");
  }

  // recent orders
  const orders = recentData.recent_orders || [];
  const ordersContainer = document.getElementById("recentOrdersList");
  if (orders.length === 0) {
    ordersContainer.innerHTML = `<div class="empty-line">${escapeHtml(t("no_orders"))}</div>`;
  } else {
    ordersContainer.innerHTML = orders
      .map(
        (o) =>
          `<div style="padding:0.5rem;border-bottom:1px solid var(--border);margin:0.2rem 0">
            ${escapeHtml(
              t("order_line", {
                id: o.id,
                table: o.table_id || t("table_none"),
                status: statusLabel(o.status),
                payment: paymentLabel(o.payment_status) || o.payment_status || "",
              })
            )}
            <div style="font-size:0.8rem;margin-top:0.2rem">${escapeHtml(
              t("order_total", { total: o.grand_total || 0 })
            )}</div>
          </div>`
      )
      .join("");
  }
}

// ---- operations health ----

// The endpoint already knows why each alert exists; this map only puts it in
// the current page language instead of the server's Arabic message.
const HEALTH_LABELS = {
  print_jobs_failed: (a) => t("health_print_failed", { count: a.count }),
  print_queue_stale: (a) => t("health_print_stale", { count: a.count }),
  shift_variance: (a) => t("health_shift_variance", { count: a.count }),
  login_lockout_wave: (a) => t("health_login_lockout", { count: a.count }),
  recent_errors: (a) => t("health_recent_errors", { count: a.count }),
  invoice_rejected: (a) => t("health_invoice_rejected", { count: a.count }),
  invoice_stuck: (a) => t("health_invoice_stuck", { count: a.count }),
  daily_summary_pending: () => t("health_summary_pending"),
};

// Errors are grouped by what broke, so twenty retries of the same call read
// as one row with a count. The newest time drives the order.
const HEALTH_FILTERS = ["today", "7d", "all"];
let healthWindow = "all";
let handledWindow = "all";
let healthRows = [];
let handledRows = [];
// The card refreshes every 30 s. Remember an open panel so the refresh does
// not close the list while the owner is reading it.
let healthDetailsOpen = false;
let handledOpen = false;

function filterCutoff(key) {
  if (key === "today") {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return start.getTime();
  }
  if (key === "7d") return Date.now() - 7 * 24 * 60 * 60 * 1000;
  return 0;
}

function inHealthWindow(value, key) {
  const ms = Date.parse(value || "");
  if (!Number.isFinite(ms)) return key === "all";
  return ms >= filterCutoff(key);
}

function healthStateBox(text, options) {
  const opts = options || {};
  const retry = opts.retry
    ? `<button type="button" class="btn-secondary" data-retry>${escapeHtml(t("health_retry"))}</button>`
    : "";
  return `<div class="state-box" role="status">
    <span>${escapeHtml(text)}</span>${retry}
  </div>`;
}

function bindRetry(box, handler) {
  const btn = box && box.querySelector("[data-retry]");
  if (btn) btn.addEventListener("click", handler);
}

function healthChips(current) {
  const labels = {
    today: t("health_filter_today"),
    "7d": t("health_filter_7d"),
    all: t("health_filter_all"),
  };
  return `<div class="chip-row" role="group">${HEALTH_FILTERS.map(
    (key) =>
      `<button type="button" class="chip" data-window="${key}" aria-pressed="${
        key === current ? "true" : "false"
      }">${escapeHtml(labels[key])}</button>`
  ).join("")}</div>`;
}

function bindChips(box, onPick) {
  if (!box) return;
  box.querySelectorAll("[data-window]").forEach((chip) => {
    chip.addEventListener("click", () => onPick(chip.dataset.window));
  });
}

function groupErrors(rows) {
  const groups = new Map();
  rows.forEach((row) => {
    const key = [row.method, row.path, row.status, row.message].join("|");
    const at = row.at || "";
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, { ...row, count: 1, last: at });
      return;
    }
    existing.count += 1;
    if (at > existing.last) {
      existing.last = at;
      existing.at = at;
    }
  });
  return [...groups.values()].sort((a, b) => String(b.last).localeCompare(String(a.last)));
}

// Dates are Latin digits inside an Arabic sentence, so pin their direction.
function whenHtml(value) {
  const exact = window.RManUI
    ? window.RManUI.formatDateTime(value)
    : new Date(value).toLocaleString();
  const relative = window.RManUI ? window.RManUI.relativeTime(value) : "";
  return `${escapeHtml(relative)} · <span dir="ltr">${escapeHtml(exact)}</span>`;
}

function renderErrorRow(row) {
  const key = `${row.method || ""} ${row.path || ""}`.trim();
  const times =
    row.count > 1
      ? ` · <span class="health-count">${escapeHtml(t("health_error_times", { count: row.count }))}</span>`
      : "";
  return `<div class="health-error">
    <div class="health-error-head">
      <strong>${escapeHtml(key)}</strong>
      <span class="muted">${escapeHtml(String(row.status || ""))}</span>
    </div>
    <div class="health-meta">${whenHtml(row.last || row.at)}${times}</div>
    <div class="health-error-msg">${escapeHtml(row.message || "")}</div>
  </div>`;
}

function renderHandledRow(row) {
  const key = `${row.method || ""} ${row.path || ""}`.trim();
  return `<div class="health-error">
    <div class="health-error-head">
      <strong>${escapeHtml(key)}</strong>
      <span class="muted">${escapeHtml(String(row.status || ""))}</span>
    </div>
    <div class="health-meta">${whenHtml(row.at)}</div>
    <div class="health-error-msg">${escapeHtml(row.message || "")}</div>
    <div class="health-meta">${escapeHtml(t("health_handled_label"))} <span dir="ltr">${escapeHtml(
      window.RManUI
        ? window.RManUI.formatDateTime(row.resolved_at)
        : new Date(row.resolved_at).toLocaleString()
    )}</span> — ${escapeHtml(row.resolved_by_name || "—")}</div>
  </div>`;
}

async function loadOpsHealth() {
  const container = document.getElementById("opsHealthList");
  if (!container) return;
  let data = null;
  try {
    const res = await fetch("/api/monitoring/overview", { headers: authHeaders() });
    if (handleUnauthorized(res)) return;
    if (res.ok) data = await res.json();
  } catch (err) {
    data = null;
  }
  if (!data) {
    container.innerHTML = healthStateBox(t("ops_health_unavailable"), { retry: true });
    bindRetry(container, loadOpsHealth);
    return;
  }
  const alerts = data.alerts || [];
  container.innerHTML = alerts.length
    ? alerts
        .map((alert) => {
          const label = HEALTH_LABELS[alert.kind];
          const text = label ? label(alert) : alert.message;
          if (alert.kind === "recent_errors") {
            // The count alone does not say what broke. Open the list here.
            return `<button type="button" class="health-alert" data-health-details aria-expanded="false">
              <span>${escapeHtml(text)}</span>
              <span class="health-chevron" aria-hidden="true">▾</span>
            </button>
            <div class="health-details" id="healthErrorDetails" hidden></div>`;
          }
          return `<div class="low-stock-row" style="margin:0.3rem 0">${escapeHtml(text)}</div>`;
        })
        .join("")
    : `<div class="alert alert-success" style="margin:0.3rem 0">${escapeHtml(t("ops_health_ok"))}</div>`;

  const toggle = container.querySelector("[data-health-details]");
  if (toggle) toggle.addEventListener("click", () => toggleErrorDetails(toggle));

  // Handled errors stay readable for the retention window, so a past incident
  // can still be reviewed with who closed it and when.
  container.insertAdjacentHTML(
    "beforeend",
    `<div class="health-actions">
      <button type="button" class="btn-secondary" data-health-handled>${escapeHtml(
        t("health_show_handled")
      )}</button>
    </div>
    <div class="health-details" id="healthHandledList" hidden></div>`
  );
  const handledBtn = container.querySelector("[data-health-handled]");
  if (handledBtn) handledBtn.addEventListener("click", () => toggleHandledErrors(handledBtn));

  if (handledOpen && handledBtn) toggleHandledErrors(handledBtn);
  if (healthDetailsOpen && toggle) toggleErrorDetails(toggle);
}

async function toggleHandledErrors(button) {
  const box = document.getElementById("healthHandledList");
  if (!box) return;
  if (!box.hidden) {
    box.hidden = true;
    handledOpen = false;
    return;
  }
  box.hidden = false;
  handledOpen = true;
  box.innerHTML = healthStateBox(t("loading"));

  let rows = [];
  let failed = false;
  try {
    const res = await fetch("/api/monitoring/errors?resolved=1&limit=100", {
      headers: authHeaders(),
    });
    if (handleUnauthorized(res)) return;
    if (res.ok) {
      const data = await res.json();
      rows = (data.errors || []).filter((row) => row.resolved_at);
    } else {
      failed = true;
    }
  } catch (err) {
    failed = true;
  }

  if (failed) {
    box.innerHTML = healthStateBox(t("health_load_failed"), { retry: true });
    bindRetry(box, () => toggleHandledErrors(button));
    return;
  }
  handledRows = rows;
  renderHandled(Boolean(button));
}

function renderHandled() {
  const box = document.getElementById("healthHandledList");
  if (!box) return;
  const rows = handledRows.filter((row) => inHealthWindow(row.at, handledWindow));
  box.innerHTML =
    healthChips(handledWindow) +
    (rows.length
      ? rows.map(renderHandledRow).join("")
      : healthStateBox(t("health_handled_empty")));
  bindChips(box, (key) => {
    handledWindow = key;
    renderHandled();
  });
}

async function toggleErrorDetails(button) {
  const box = document.getElementById("healthErrorDetails");
  if (!box) return;
  if (!box.hidden) {
    box.hidden = true;
    healthDetailsOpen = false;
    button.setAttribute("aria-expanded", "false");
    return;
  }
  box.hidden = false;
  healthDetailsOpen = true;
  button.setAttribute("aria-expanded", "true");
  box.innerHTML = healthStateBox(t("loading"));

  let rows = [];
  let failed = false;
  try {
    const res = await fetch("/api/monitoring/errors?limit=100", { headers: authHeaders() });
    if (handleUnauthorized(res)) return;
    if (res.ok) {
      const data = await res.json();
      rows = data.errors || [];
    } else {
      failed = true;
    }
  } catch (err) {
    failed = true;
  }

  if (failed) {
    box.innerHTML = healthStateBox(t("health_load_failed"), { retry: true });
    bindRetry(box, () => toggleErrorDetails(button));
    return;
  }

  healthRows = rows;
  renderHealthDetails(button);
}

function renderHealthDetails(button) {
  const box = document.getElementById("healthErrorDetails");
  if (!box) return;
  const rows = healthRows.filter((row) => inHealthWindow(row.at, healthWindow));
  const grouped = groupErrors(rows);
  box.innerHTML =
    healthChips(healthWindow) +
    (grouped.length
      ? grouped.map(renderErrorRow).join("")
      : `<div class="state-box">${escapeHtml(t("health_errors_none"))}</div>`) +
    (grouped.length
      ? `<div class="health-actions"><button type="button" class="btn-secondary" data-health-resolve>${escapeHtml(
          t("health_resolve")
        )}</button></div>`
      : "");
  bindChips(box, (key) => {
    healthWindow = key;
    renderHealthDetails(button);
  });
  const resolveBtn = box.querySelector("[data-health-resolve]");
  if (resolveBtn) resolveBtn.addEventListener("click", resolveHealthErrors);
}

async function resolveHealthErrors() {
  try {
    const res = await fetch("/api/monitoring/errors/resolve", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({}),
    });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      if (window.RManUI) window.RManUI.toast(t("health_load_failed"), "error");
      return;
    }
  } catch (err) {
    if (window.RManUI) window.RManUI.toast(t("health_load_failed"), "error");
    return;
  }
  if (window.RManUI) window.RManUI.toast(t("health_resolved_ok"), "success");
  loadOpsHealth();
}

// ---- reports ----

function setMetric(id, value) {
  document.getElementById(id).querySelector(".metric-value").textContent = value;
}

// A small line under the number: how much it moved against the same-length
// window before it. No previous data means no line, not a misleading 0%.
function setDelta(id, pct) {
  const box = document.getElementById(id);
  if (!box) return;
  let el = box.querySelector(".metric-delta");
  if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement("div");
    el.className = "metric-delta";
    el.style.cssText = "font-size:0.75rem;margin-top:0.15rem;color:var(--muted)";
    box.appendChild(el);
  }
  const value = Number(pct);
  el.textContent = t("kpi_change", { pct: `${value > 0 ? "+" : ""}${value}` });
  el.style.color = value > 0 ? "var(--ok)" : value < 0 ? "var(--danger)" : "var(--muted)";
}

let ledgerOffset = 0;
const LEDGER_PAGE_SIZE = 20;

function reportPeriod() {
  return document.getElementById("reportPeriod").value;
}

function reportBranchId() {
  const s = document.getElementById("reportBranch");
  return s && s.value;
}

function withBranch(url) {
  const branchId = reportBranchId();
  return branchId
    ? `${url}${url.includes("?") ? "&" : "?"}branch_id=${encodeURIComponent(branchId)}`
    : url;
}

function withPeriod(url) {
  const period = reportPeriod();
  return withBranch(`${url}${url.includes("?") ? "&" : "?"}period=${encodeURIComponent(period)}`);
}

async function loadKpis() {
  const kpiData = await fetchJson(withBranch(`/api/reports/kpis?period=${reportPeriod()}`));
  const k = kpiData && kpiData.kpis;
  if (k) {
    setMetric("reportRevenue", Number(k.revenue).toFixed(2));
    setMetric("reportOrders", k.orders_count);
    setMetric("reportAvg", Number(k.avg_order).toFixed(2));
    setMetric("reportNewCustomers", k.new_customers);
    setMetric("reportProfit", Number(k.gross_profit).toFixed(2));
    const changes = kpiData.changes || {};
    setDelta("reportRevenue", changes.revenue_pct);
    setDelta("reportOrders", changes.orders_pct);
    setDelta("reportAvg", changes.avg_order_pct);
    document.getElementById("reportRange").textContent = t("report_range", {
      from: kpiData.from,
      to: kpiData.to,
    });
  }
}

async function loadTopItems() {
  const topData = await fetchJson(withPeriod("/api/reports/top-items?limit=5"));
  if (!topData) return false;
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
    : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("no_sales"))}</div>`;
  return true;
}

async function loadPaymentBreakdown() {
  const payData = await fetchJson(withPeriod("/api/reports/payment-breakdown"));
  if (!payData) return false;
  const payContainer = document.getElementById("paymentBreakdownList");
  const breakdown = (payData && payData.breakdown) || [];
  payContainer.innerHTML = breakdown.length
    ? breakdown
        .map(
          (row) => `<div class="list-row">
            <span>${escapeHtml(paymentLabel(row.method))}</span>
            <span class="muted">${row.count} — ${Number(row.total).toFixed(2)}</span>
          </div>`
        )
        .join("")
    : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("no_payments"))}</div>`;
  return true;
}

async function loadSales() {
  const salesData = await fetchJson(withBranch("/api/reports/sales?group=day"));
  if (!salesData) return false;
  const salesContainer = document.getElementById("salesList");
  const series = ((salesData && salesData.series) || []).slice(-10).reverse();
  salesContainer.innerHTML = series.length
    ? series
        .map(
          (row) => `<div class="list-row">
            <span>${escapeHtml(String(row.bucket).slice(0, 10))}</span>
            <span class="muted">${escapeHtml(
              t("by_branch_line", { orders: row.orders_count, revenue: Number(row.revenue).toFixed(2) })
            )}</span>
          </div>`
        )
        .join("")
    : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("no_sales"))}</div>`;
  return true;
}

async function loadMenuEngineering() {
  const menuEngData = await fetchJson(withPeriod("/api/reports/menu-engineering"));
  if (!menuEngData) return false;
  const meContainer = document.getElementById("menuEngineeringList");
  const meItems = (menuEngData && menuEngData.items) || [];
  const quadLabel = {
    star: t("quad_star"),
    plowhorse: t("quad_plowhorse"),
    puzzle: t("quad_puzzle"),
    dog: t("quad_dog"),
  };
  const recLabel = {
    keep: t("rec_keep"),
    "raise price or reduce cost": t("rec_raise"),
    promote: t("rec_promote"),
    "remove or rework": t("rec_remove"),
  };
  if (meContainer) {
    meContainer.innerHTML = meItems.length
      ? `<table>
          <thead><tr>
            <th>${escapeHtml(t("recipes_item"))}</th>
            <th>${escapeHtml(t("me_quadrant"))}</th>
            <th>${escapeHtml(t("me_sold"))}</th>
            <th>${escapeHtml(t("me_margin"))}</th>
            <th>${escapeHtml(t("me_action"))}</th>
          </tr></thead>
          <tbody>${meItems
            .map(
              (row) => `<tr>
                <td>${escapeHtml(row.name)}</td>
                <td>${escapeHtml(quadLabel[row.classification] || row.classification)}</td>
                <td>${Number(row.qty_sold || 0)}</td>
                <td>${Number(row.contribution_margin || 0).toFixed(2)}</td>
                <td>${escapeHtml(recLabel[row.recommendation] || row.recommendation)}</td>
              </tr>`
            )
            .join("")}</tbody>
        </table>`
      : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("no_sales"))}</div>`;
  }
  return true;
}

async function loadSla() {
  const slaData = await fetchJson(withPeriod("/api/reports/sla"));
  if (!slaData) return false;
  const slaContainer = document.getElementById("slaSummary");
  if (slaContainer && slaData && slaData.summary) {
    const s = slaData.summary;
    const mins = (sec) => (sec === null || sec === undefined ? "—" : t("sla_minutes", { value: (Number(sec) / 60).toFixed(1) }));
    const pct = (v) => (v === null || v === undefined ? "—" : `${Number(v).toFixed(1)}%`);
    const line = (labelKey, bucket, targetMin) => `<tr>
      <td>${escapeHtml(t(labelKey))}</td>
      <td>${escapeHtml(mins(bucket.avg_seconds))}</td>
      <td>${escapeHtml(mins(bucket.median_seconds))}</td>
      <td>${escapeHtml(mins(bucket.p90_seconds))}</td>
      <td>${escapeHtml(t("sla_minutes", { value: targetMin }))}</td>
      <td>${escapeHtml(pct(bucket.compliance_pct))}</td>
    </tr>`;
    const dayRows = ((slaData.days) || [])
      .slice()
      .reverse()
      .map((d) => `<tr>
        <td>${escapeHtml(d.day)}</td>
        <td>${Number(d.orders_count || 0)}</td>
        <td>${escapeHtml(mins(d.avg_prep_seconds))}</td>
        <td>${escapeHtml(mins(d.avg_serve_seconds))}</td>
        <td>${escapeHtml(mins(d.avg_total_seconds))}</td>
      </tr>`)
      .join("");
    slaContainer.innerHTML = s.orders_total
      ? `<table>
          <thead><tr>
            <th>${escapeHtml(t("sla_metric"))}</th>
            <th>${escapeHtml(t("sla_avg"))}</th>
            <th>${escapeHtml(t("sla_median"))}</th>
            <th>${escapeHtml(t("sla_p90"))}</th>
            <th>${escapeHtml(t("sla_target"))}</th>
            <th>${escapeHtml(t("sla_compliance"))}</th>
          </tr></thead>
          <tbody>
            ${line("sla_prep", s.prep, s.targets.prep_min)}
            ${line("sla_serve", s.serve, s.targets.serve_min)}
            ${line("sla_total", s.total, s.targets.prep_min + s.targets.serve_min)}
          </tbody>
        </table>
        ${dayRows ? `<table style="margin-top:0.8rem">
          <thead><tr>
            <th>${escapeHtml(t("sla_day"))}</th>
            <th>${escapeHtml(t("sla_orders"))}</th>
            <th>${escapeHtml(t("sla_prep"))}</th>
            <th>${escapeHtml(t("sla_serve"))}</th>
            <th>${escapeHtml(t("sla_total"))}</th>
          </tr></thead>
          <tbody>${dayRows}</tbody>
        </table>` : ""}`
      : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("sla_no_data"))}</div>`;
  }
  return true;
}

async function loadKitchenPerformance() {
  const kp = await fetchJson(withPeriod("/api/reports/kitchen-performance"));
  if (!kp) return false;
  const kpContainer = document.getElementById("kitchenPerformanceList");
  if (kpContainer) {
    const items = (kp && kp.items) || [];
    const mins = (sec) => (sec === null || sec === undefined ? "—" : (Number(sec) / 60).toFixed(1));
    kpContainer.innerHTML = items.length
      ? `<table>
          <thead><tr>
            <th>${escapeHtml(t("kp_item"))}</th>
            <th>${escapeHtml(t("kp_station"))}</th>
            <th>${escapeHtml(t("kp_orders"))}</th>
            <th>${escapeHtml(t("kp_avg_prep"))}</th>
            <th>${escapeHtml(t("kp_compliance"))}</th>
          </tr></thead>
          <tbody>${items
            .map(
              (r) => `<tr>
                <td>${escapeHtml(r.name)}</td>
                <td>${escapeHtml(r.station)}</td>
                <td>${Number(r.orders_count || 0)}</td>
                <td>${escapeHtml(mins(r.avg_seconds))}</td>
                <td>${r.compliance_pct == null ? "—" : `${Number(r.compliance_pct).toFixed(1)}%`}</td>
              </tr>`
            )
            .join("")}</tbody>
        </table>`
      : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("kp_no_data"))}</div>`;

    // Who closed the lines fastest. Lines with no staff id are left out by the
    // server, so this table never shows an anonymous row.
    const chefContainer = document.getElementById("kpChefList");
    const chefs = (kp && kp.chefs) || [];
    if (chefContainer) {
      chefContainer.innerHTML = chefs.length
        ? `<table>
            <thead><tr>
              <th>${escapeHtml(t("kp_chef"))}</th>
              <th>${escapeHtml(t("kp_lines"))}</th>
              <th>${escapeHtml(t("kp_avg_prep"))}</th>
            </tr></thead>
            <tbody>${chefs
              .map(
                (r) => `<tr>
                  <td>${escapeHtml(r.name || "—")}</td>
                  <td>${Number(r.lines || 0)}</td>
                  <td>${escapeHtml(mins(r.avg_prep_seconds))}</td>
                </tr>`
              )
              .join("")}</tbody>
          </table>`
        : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("kp_no_data"))}</div>`;
    }
  }
  return true;
}

async function loadHourly() {
  const container = document.getElementById("hourlyList");
  if (!container) return;
  const data = await fetchJson(withBranch("/api/reports/hourly"));
  if (!data) return false;
  const rows = (data && data.hourly) || [];
  if (!rows.length) {
    container.innerHTML = `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("hourly_none"))}</div>`;
    return;
  }
  const peak = rows.reduce((best, r) => (Number(r.orders_count) > Number(best.orders_count) ? r : best), rows[0]);
  container.innerHTML =
    `<p style="font-size:0.85rem;margin:0 0 0.4rem">${escapeHtml(
      t("hourly_peak", { hour: String(peak.hour).padStart(2, "0"), count: peak.orders_count })
    )}</p>` +
    `<table>
      <thead><tr>
        <th>${escapeHtml(t("hourly_hour"))}</th>
        <th>${escapeHtml(t("hourly_orders"))}</th>
      </tr></thead>
      <tbody>${rows
        .map(
          (r) => `<tr>
            <td dir="ltr">${escapeHtml(String(r.hour).padStart(2, "0"))}:00</td>
            <td>${Number(r.orders_count || 0)}</td>
          </tr>`
        )
        .join("")}</tbody>
    </table>`;
  return true;
}

const ORDER_TYPE_KEYS = {
  dine_in: "order_type_dine_in",
  takeaway: "order_type_takeaway",
  delivery: "order_type_delivery",
};

async function loadOrderTypes() {
  const container = document.getElementById("orderTypesList");
  if (!container) return;
  const data = await fetchJson(withPeriod("/api/reports/order-types"));
  if (!data) return false;
  const rows = (data && data.types) || [];
  container.innerHTML = rows.length
    ? `<table>
        <thead><tr>
          <th>${escapeHtml(t("order_types_type"))}</th>
          <th>${escapeHtml(t("order_types_count"))}</th>
          <th>${escapeHtml(t("order_types_revenue"))}</th>
        </tr></thead>
        <tbody>${rows
          .map((r) => {
            const key = ORDER_TYPE_KEYS[r.order_type];
            const label = key && t(key) !== key ? t(key) : r.order_type || "—";
            return `<tr>
              <td>${escapeHtml(label)}</td>
              <td>${Number(r.count || 0)}</td>
              <td>${Number(r.revenue || 0).toFixed(2)}</td>
            </tr>`;
          })
          .join("")}</tbody>
      </table>`
    : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("no_data"))}</div>`;
  return true;
}

async function loadRecalls() {
  const container = document.getElementById("recallsList");
  if (!container) return;
  const data = await fetchJson(withPeriod("/api/reports/recalls"));
  if (!data) return false;
  const summary = (data && data.summary) || { lines: 0 };
  if (!data || !summary.lines) {
    container.innerHTML = `<div class="muted" style="font-size:0.85rem">${escapeHtml(
      t("recalls_no_data")
    )}</div>`;
    return;
  }
  const lang = document.documentElement.lang === "en" ? "en" : "ar";
  const table = (titleKey, headKey, rows, label) =>
    rows.length
      ? `<table style="margin-bottom:0.8rem">
          <caption style="text-align:start;font-weight:600;font-size:0.85rem;margin:0.3rem 0">${escapeHtml(
            t(titleKey)
          )}</caption>
          <thead><tr>
            <th>${escapeHtml(t(headKey))}</th>
            <th>${escapeHtml(t("cancel_col_lines"))}</th>
            <th>${escapeHtml(t("cancel_col_qty"))}</th>
            <th>${escapeHtml(t("cancel_col_value"))}</th>
          </tr></thead>
          <tbody>${rows
            .map(
              (row) => `<tr>
                <td>${escapeHtml(String(label(row) || "—"))}</td>
                <td>${Number(row.lines || 0)}</td>
                <td>${Number(row.qty || 0)}</td>
                <td>${Number(row.value || 0).toFixed(2)}</td>
              </tr>`
            )
            .join("")}</tbody>
        </table>`
      : "";

  container.innerHTML =
    `<p style="font-size:0.85rem;margin:0 0 0.4rem">${escapeHtml(
      t("recalls_summary", {
        lines: summary.lines,
        orders: summary.order_recalls || 0,
        value: Number(summary.value || 0).toFixed(2),
      })
    )}</p>` +
    (summary.remake_pct == null
      ? ""
      : `<p style="font-size:0.85rem;margin:0 0 0.6rem">${escapeHtml(
          t("recalls_remake_ratio", { pct: summary.remake_pct, waste: summary.waste_lines || 0 })
        )}</p>`) +
    table("cancel_by_reason", "cancel_col_reason", data.by_reason || [], (row) =>
      (!row.code && t("cancel_reason_unspecified")) ||
      (lang === "en" ? row.name_en || row.name : row.name || row.name_en) ||
      row.code
    ) +
    table("cancel_by_unit", "cancel_col_unit", data.by_unit || [], (row) =>
      row.unit_id ? (lang === "en" ? row.name_en || row.name : row.name || row.name_en) || row.station : t("cancel_unit_none")
    ) +
    table("cancel_by_staff", "cancel_col_staff", data.by_staff || [], (row) =>
      row.staff_id ? row.name : t("cancel_staff_unknown")
    ) +
    table("recalls_by_item", "recipes_item", data.by_item || [], (row) => row.name);
  return true;
}

async function loadCancellations() {
  const data = await fetchJson(withPeriod("/api/reports/cancellations"));
  if (!data) return false;
  const container = document.getElementById("cancellationsList");
  if (!container) return;
  const summary = (data && data.summary) || { lines: 0, qty: 0, value: 0 };
  if (!data || summary.lines === 0) {
    container.innerHTML = `<div class="muted" style="font-size:0.85rem">${escapeHtml(
      t("cancellations_no_data")
    )}</div>`;
    return;
  }

  const lang = document.documentElement.lang === "en" ? "en" : "ar";
  const reasonLabel = (row) =>
    (!row.code && t("cancel_reason_unspecified")) ||
    (lang === "en" ? row.name_en || row.name : row.name || row.name_en) ||
    row.code;
  const unitLabel = (row) =>
    row.unit_id
      ? (lang === "en" ? row.name_en || row.name : row.name || row.name_en) || row.station
      : t("cancel_unit_none");
  const staffLabel = (row) => (row.staff_id ? row.name : t("cancel_staff_unknown"));

  const table = (titleKey, headKey, rows, label) => `<table style="margin-bottom:0.8rem">
      <caption style="text-align:start;font-weight:600;font-size:0.85rem;margin:0.3rem 0">${escapeHtml(
        t(titleKey)
      )}</caption>
      <thead><tr>
        <th>${escapeHtml(t(headKey))}</th>
        <th>${escapeHtml(t("cancel_col_lines"))}</th>
        <th>${escapeHtml(t("cancel_col_qty"))}</th>
        <th>${escapeHtml(t("cancel_col_value"))}</th>
      </tr></thead>
      <tbody>${rows
        .map(
          (row) => `<tr>
            <td>${escapeHtml(String(label(row) || "—"))}</td>
            <td>${Number(row.lines || 0)}</td>
            <td>${Number(row.qty || 0)}</td>
            <td>${Number(row.value || 0).toFixed(2)}</td>
          </tr>`
        )
        .join("")}</tbody>
    </table>`;

  container.innerHTML =
    `<p style="font-size:0.85rem;margin:0 0 0.5rem">${escapeHtml(
      t("cancellations_summary", {
        lines: summary.lines,
        qty: summary.qty,
        value: Number(summary.value).toFixed(2),
      })
    )}</p>` +
    table("cancel_by_reason", "cancel_col_reason", data.by_reason || [], reasonLabel) +
    table("cancel_by_unit", "cancel_col_unit", data.by_unit || [], unitLabel) +
    table("cancel_by_staff", "cancel_col_staff", data.by_staff || [], staffLabel);
  return true;
}

async function loadLedgerPreview() {
  const ledgerData = await fetchJson(
    withPeriod(`/api/reports/ledger?limit=${LEDGER_PAGE_SIZE}&offset=${ledgerOffset}`)
  );
  if (!ledgerData) return false;
  const ledgerContainer = document.getElementById("ledgerPreview");
  const entries = (ledgerData && ledgerData.entries) || [];
  if (ledgerContainer) {
    ledgerContainer.innerHTML = entries.length
      ? `<table>
          <thead><tr>
            <th>${escapeHtml(t("ledger_date"))}</th>
            <th>${escapeHtml(t("ledger_type"))}</th>
            <th>${escapeHtml(t("ledger_ref"))}</th>
            <th>${escapeHtml(t("ledger_method"))}</th>
            <th>${escapeHtml(t("ledger_amount"))}</th>
            <th>${escapeHtml(t("ledger_balance"))}</th>
          </tr></thead>
          <tbody>${entries
            .map(
              (e) => `<tr>
                <td>${escapeHtml(String(e.created_at).slice(0, 16).replace("T", " "))}</td>
                <td>${escapeHtml(e.entry_type)}</td>
                <td>${escapeHtml(String(e.reference || ""))}</td>
                <td>${escapeHtml(e.method || "")}</td>
                <td>${Number(e.amount).toFixed(2)}</td>
                <td>${Number(e.balance).toFixed(2)}</td>
              </tr>`
            )
            .join("")}</tbody>
        </table>`
      : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("ledger_no_data"))}</div>`;
  }
  // pagination controls
  const total = (ledgerData && ledgerData.total_count) || 0;
  const info = document.getElementById("ledgerPageInfo");
  if (info) {
    const from = total === 0 ? 0 : ledgerOffset + 1;
    const to = Math.min(ledgerOffset + entries.length, total);
    info.textContent = `${from}-${to} / ${total}`;
  }
  const prevBtn = document.getElementById("ledgerPrevBtn");
  const nextBtn = document.getElementById("ledgerNextBtn");
  if (prevBtn) prevBtn.disabled = ledgerOffset === 0;
  if (nextBtn) nextBtn.disabled = ledgerOffset + entries.length >= total;
  return true;
}

// ---- lazy report sections -------------------------------------------------
// Only the KPI strip loads with the page. Every other report waits until its
// box is near the screen (IntersectionObserver). Changing the period or branch
// cancels the old requests and reloads only the sections already loaded.

const REPORT_SECTIONS = [
  ["topItems", "topItemsList", loadTopItems],
  ["payment", "paymentBreakdownList", loadPaymentBreakdown],
  ["sales", "salesList", loadSales],
  ["menuEngineering", "menuEngineeringList", loadMenuEngineering],
  ["sla", "slaSummary", loadSla],
  ["kitchen", "kitchenPerformanceList", loadKitchenPerformance],
  ["hourly", "hourlyList", loadHourly],
  ["orderTypes", "orderTypesList", loadOrderTypes],
  ["recalls", "recallsList", loadRecalls],
  ["cancellations", "cancellationsList", loadCancellations],
  ["ledger", "ledgerPreview", loadLedgerPreview],
];

const loadedReportSections = new Set();
const lazySectionObserver =
  typeof IntersectionObserver === "function"
    ? new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            const key = entry.target.getAttribute("data-report-section");
            lazySectionObserver.unobserve(entry.target);
            if (key) {
              loadedReportSections.add(key);
              loadReportSection(key);
            }
          });
        },
        { rootMargin: "120px" }
      )
    : null;

let reportsGeneration = 0;
let reportAbort = null;

function renderSectionRetry(elId, key) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.innerHTML =
    `<div class="ui-error-state" role="alert"><span>${escapeHtml(t("load_failed"))}</span> ` +
    `<button type="button" class="btn btn-sm" data-retry-section="${escapeHtml(key)}">${escapeHtml(t("retry"))}</button></div>`;
}

async function loadReportSection(key) {
  const entry = REPORT_SECTIONS.find(([k]) => k === key);
  if (!entry) return;
  const [, elId, loader] = entry;
  const gen = reportsGeneration;
  const ok = await loader();
  if (gen !== reportsGeneration) return;
  if (ok === false) renderSectionRetry(elId, key);
}

function scheduleReportSection(key, el) {
  if (loadedReportSections.has(key)) {
    loadReportSection(key);
    return;
  }
  if (!lazySectionObserver) {
    // No IntersectionObserver (old browser or test DOM): load now.
    loadedReportSections.add(key);
    loadReportSection(key);
    return;
  }
  el.setAttribute("data-report-section", key);
  lazySectionObserver.observe(el);
}

async function loadReports() {
  reportsGeneration += 1;
  if (reportAbort) reportAbort.abort();
  reportAbort = typeof AbortController === "function" ? new AbortController() : null;
  activeReportSignal = reportAbort ? reportAbort.signal : null;
  ledgerOffset = 0;
  await loadKpis();
  REPORT_SECTIONS.forEach(([key, elId]) => {
    const el = document.getElementById(elId);
    if (el) scheduleReportSection(key, el);
    else if (loadedReportSections.has(key)) loadReportSection(key);
  });
}

document.addEventListener("click", (event) => {
  const btn = event.target && event.target.closest && event.target.closest("[data-retry-section]");
  if (!btn) return;
  const key = btn.getAttribute("data-retry-section");
  loadedReportSections.add(key);
  loadReportSection(key);
});

// ---- staff ----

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
    container.innerHTML = `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("staff_empty"))}</div>`;
  } else {
    container.innerHTML = staffMembers
      .map(
        (member) => `<div class="staff-row">
          <span class="grow ${member.is_active ? "" : "inactive"}">${escapeHtml(member.name)}</span>
          <span class="role-chip">${escapeHtml(roleLabel(member.role))}</span>
          <span class="muted">${escapeHtml(member.phone)}</span>
          <span class="muted">${member.monthly_salary ? Number(member.monthly_salary).toFixed(2) : "—"}</span>
          <select class="branch-pick" data-action="assign-branch" data-staff-id="${escapeHtml(member.id)}" aria-label="${escapeHtml(t("staff_branch"))}">${branchOptions(member.branch_id)}</select>
          ${member.is_active ? `<button class="btn btn-sm btn-danger" data-action="deactivate" data-staff-id="${escapeHtml(member.id)}">${escapeHtml(t("deactivate"))}</button>` : `<span class="muted">${escapeHtml(t("inactive"))}</span>`}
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
            <button class="btn btn-sm btn-danger" data-action="delete-schedule" data-schedule-id="${escapeHtml(schedule.id)}">${escapeHtml(t("delete"))}</button>
          </div>`
        )
        .join("")
    : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("schedule_empty"))}</div>`;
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
            <span class="role-chip">${escapeHtml(roleLabel(row.role))}</span>
            <span class="muted">${escapeHtml(
              t("payroll_line", {
                days: row.days_present,
                hours: Number(row.hours_worked).toFixed(1),
              })
            )}</span>
            <span>${row.monthly_salary ? Number(row.monthly_salary).toFixed(2) : "—"}</span>
          </div>`
        )
        .join("")
    : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("payroll_empty"))}</div>`;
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
    if (raw.branch_id) body.branch_id = raw.branch_id;
    if (!body.password && !body.pin) {
      showStaffMsg(t("enter_password_or_pin"), true);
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
        showStaffMsg(data.error?.message || t("add_staff_fail"), true);
        return;
      }
      showStaffMsg(t("staff_added"));
      form.reset();
      loadStaff();
    } catch (err) {
      showStaffMsg(t("conn_error"), true);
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
        showStaffMsg(data.error?.message || t("add_schedule_fail"), true);
        return;
      }
      showStaffMsg(t("schedule_added"));
      form.reset();
      loadSchedules();
    } catch (err) {
      showStaffMsg(t("conn_error"), true);
    }
  });

  document.getElementById("payrollBtn").addEventListener("click", loadPayroll);

  const exportBtn = document.getElementById("payrollExportBtn");
  if (exportBtn) {
    exportBtn.addEventListener("click", () => {
      const monthInput = document.getElementById("payrollMonth");
      const month = monthInput && monthInput.value ? monthInput.value : new Date().toISOString().slice(0, 7);
      const url = `/api/staff/payroll/export?month=${encodeURIComponent(month)}`;
      const a = document.createElement("a");
      a.href = url;
      a.setAttribute("download", `attendance-${month}.csv`);
      // carry auth via fetch instead of direct link
      (async () => {
        try {
          const res = await fetch(url, { headers: authHeaders() });
          if (!res.ok) { if (window.RManUI) window.RManUI.toast(t("conn_error"), "error"); return; }
          const blob = await res.blob();
          const objectUrl = URL.createObjectURL(blob);
          a.href = objectUrl;
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(objectUrl);
        } catch (err) {
          if (window.RManUI) window.RManUI.toast(t("conn_error"), "error");
        }
      })();
    });
  }

  // Branch assignment for an existing staff member.
  document.getElementById("staffList").addEventListener("change", async (event) => {
    const select = event.target.closest("select[data-action='assign-branch']");
    if (!select) return;
    select.disabled = true;
    try {
      const res = await fetch(`/api/staff/${select.dataset.staffId}`, {
        method: "PATCH",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ branch_id: select.value || null }),
      });
      if (handleUnauthorized(res)) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showStaffMsg(data.error?.message || t("staff_branch_fail"), true);
        loadStaff();
        return;
      }
      showStaffMsg(t("staff_branch_updated"));
      loadStaff();
    } catch (err) {
      showStaffMsg(t("conn_error"), true);
      loadStaff();
    } finally {
      select.disabled = false;
    }
  });

  document.getElementById("staffList").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action='deactivate']");
    if (!button) return;
    if (!confirm(t("confirm_deactivate"))) return;
    try {
      const res = await fetch(`/api/staff/${button.dataset.staffId}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (handleUnauthorized(res)) return;
      if (!res.ok) {
        showStaffMsg(t("deactivate_fail"), true);
        return;
      }
      showStaffMsg(t("staff_deactivated"));
      loadStaff();
    } catch (err) {
      showStaffMsg(t("conn_error"), true);
    }
  });

  document.getElementById("scheduleList").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action='delete-schedule']");
    if (!button) return;
    if (!confirm(t("confirm_delete_schedule"))) return;
    try {
      const res = await fetch(`/api/staff/schedules/${button.dataset.scheduleId}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (handleUnauthorized(res)) return;
      if (!res.ok) {
        showStaffMsg(t("delete_schedule_fail"), true);
        return;
      }
      showStaffMsg(t("schedule_deleted"));
      loadSchedules();
    } catch (err) {
      showStaffMsg(t("conn_error"), true);
    }
  });
}

// ---- branches ----
let branches = [];

// Options for the staff form and each staff row. An empty value means the
// staff member is not tied to a branch (the POS then asks them to pick one).
function branchOptions(selected) {
  const options = [`<option value="">${escapeHtml(t("branch_unassigned"))}</option>`];
  // Only active branches can be sold from, but keep the current assignment
  // visible even if that branch was deactivated later.
  branches
    .filter((branch) => branch.is_active !== false || branch.id === selected)
    .forEach((branch) => {
      options.push(
        `<option value="${escapeHtml(branch.id)}"${branch.id === selected ? " selected" : ""}>${escapeHtml(
          branch.name
        )}</option>`
      );
    });
  return options.join("");
}

function renderBranches() {
  const container = document.getElementById("branchList");
  if (!container) return;
  if (branches.length === 0) {
    container.innerHTML = `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("branch_empty"))}</div>`;
    return;
  }
  container.innerHTML = branches
    .map(
      (b) => `<div class="staff-row">
        <span class="grow">${escapeHtml(b.name)}</span>
        <span class="role-chip">${escapeHtml(t(b.is_active ? "active" : "inactive"))}</span>
        <button class="btn btn-sm" data-action="toggle-branch" data-branch-id="${escapeHtml(b.id)}" data-active="${b.is_active}">${escapeHtml(t(b.is_active ? "deactivate" : "activate"))}</button>
      </div>`
    )
    .join("");
}

// The late-table limit of one branch. The server checks the range; the form
// checks it too so the manager sees the mistake at once.
function fillBranchSettingsOptions() {
  const select = document.getElementById("branchSettingsBranch");
  if (!select) return;
  const current = select.value;
  select.innerHTML = branches
    .map(
      (b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`
    )
    .join("");
  if (branches.some((b) => b.id === current)) select.value = current;
  syncBranchSettingsInput();
}

function syncBranchSettingsInput() {
  const form = document.getElementById("branchSettingsForm");
  const select = document.getElementById("branchSettingsBranch");
  if (!form || !select) return;
  const branch = branches.find((b) => b.id === select.value);
  const minutes = branch && branch.settings ? branch.settings.table_attention_minutes : null;
  form.elements.table_attention_minutes.value =
    minutes === undefined || minutes === null ? "" : minutes;
}

function showBranchMsg(text, isError) {
  const el = document.getElementById("branchMsg");
  if (!el) return;
  el.textContent = text;
  el.className = `alert show ${isError ? "alert-error" : "alert-success"}`;
  el.style.display = "block";
  clearTimeout(showBranchMsg.timer);
  showBranchMsg.timer = setTimeout(() => {
    el.style.display = "none";
  }, 4000);
}

async function loadBranches() {
  const data = await fetchJson("/api/branches");
  branches = (data && data.branches) || [];
  renderBranches();
  fillBranchSettingsOptions();
  const staffBranch = document.getElementById("staffBranch");
  if (staffBranch) staffBranch.innerHTML = branchOptions(staffBranch.value);

  // Report filter: every branch (including inactive, for history) or one.
  const reportBranch = document.getElementById("reportBranch");
  if (reportBranch) {
    const current = reportBranch.value;
    reportBranch.innerHTML =
      `<option value="">${escapeHtml(t("all_branches"))}</option>` +
      branches
        .map(
          (branch) =>
            `<option value="${escapeHtml(branch.id)}">${escapeHtml(branch.name)}</option>`
        )
        .join("");
    reportBranch.value = branches.some((branch) => branch.id === current) ? current : "";
  }
  if (staffMembers.length > 0) renderStaff();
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
            <span class="muted">${escapeHtml(
              t("by_branch_line", {
                orders: r.orders_count || 0,
                revenue: Number(r.revenue || 0).toFixed(2),
              })
            )}</span>
          </div>`
        )
        .join("")
    : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("no_data"))}</div>`;
}

function initBranches() {
  const card = document.getElementById("branchesCard");
  if (card) card.style.display = "block";
  loadBranches();
  const reportBranch = document.getElementById("reportBranch");
  if (reportBranch) reportBranch.addEventListener("change", loadReports);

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
          showStaffMsg(data.error?.message || t("branch_add_fail"), true);
          return;
        }
        form.reset();
        loadBranches();
      } catch (err) {
        showStaffMsg(t("conn_error"), true);
      }
    });
  }

  const settingsForm = document.getElementById("branchSettingsForm");
  if (settingsForm) {
    const branchSelect = document.getElementById("branchSettingsBranch");
    if (branchSelect) branchSelect.addEventListener("change", syncBranchSettingsInput);
    settingsForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const branchId = settingsForm.elements.branch_id.value;
      const minutes = Number(settingsForm.elements.table_attention_minutes.value);
      if (!branchId || !Number.isInteger(minutes) || minutes < 5 || minutes > 180) {
        showBranchMsg(t("branch_late_limit_invalid"), true);
        return;
      }
      try {
        const res = await fetch(`/api/branches/${branchId}/settings`, {
          method: "PATCH",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ settings: { table_attention_minutes: minutes } }),
        });
        if (handleUnauthorized(res)) return;
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showBranchMsg(data.error?.message || t("branch_update_fail"), true);
          return;
        }
        showBranchMsg(t("branch_late_limit_saved", { minutes }), false);
        loadBranches();
      } catch (err) {
        showBranchMsg(t("conn_error"), true);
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
          showStaffMsg(t("branch_update_fail"), true);
          return;
        }
        loadBranches();
      } catch (err) {
        showStaffMsg(t("conn_error"), true);
      }
    });
  }
}

// ---- budgets ----

const BUDGET_LABELS = {
  revenue: () => t("budget_revenue"),
  food_cost: () => t("budget_food_cost"),
  labor: () => t("budget_labor"),
  overhead: () => t("budget_overhead"),
};

async function loadBudgets() {
  const card = document.getElementById("budgetsCard");
  const list = document.getElementById("budgetList");
  const form = document.getElementById("budgetForm");
  if (!card || !list || !form) return;
  card.style.display = "block";
  const period = form.elements.period.value;
  const branchId = form.elements.branch_id.value;
  const query =
    `/api/budgets/variance?period=${encodeURIComponent(period)}` +
    (branchId ? `&branch_id=${encodeURIComponent(branchId)}` : "");
  const data = await fetchJson(query);
  const rows = (data && data.items) || [];
  list.innerHTML = rows.length
    ? `<table>
        <thead><tr>
          <th>${escapeHtml(t("budget_category"))}</th>
          <th>${escapeHtml(t("budget_amount"))}</th>
          <th>${escapeHtml(t("budget_actual"))}</th>
          <th>${escapeHtml(t("budget_variance"))}</th>
        </tr></thead>
        <tbody>${rows
          .map((row) => {
            const label = (BUDGET_LABELS[row.category] || (() => row.category))();
            const pct = row.variance_pct == null ? "—" : `${row.variance_pct}%`;
            // These actuals come from recipe extras, not payroll or bills.
            const tag =
              row.actual_source === "recipe"
                ? ` <span class="muted" style="font-size:0.75rem">${escapeHtml(
                    t("budget_recipe_tag")
                  )}</span>`
                : "";
            return `<tr>
              <td>${escapeHtml(label)}</td>
              <td>${Number(row.budget || 0).toFixed(2)}</td>
              <td>${Number(row.actual || 0).toFixed(2)}${tag}</td>
              <td>${Number(row.variance || 0).toFixed(2)} (${escapeHtml(pct)})</td>
            </tr>`;
          })
          .join("")}</tbody>
      </table>`
    : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("budget_empty"))}</div>`;
  if (rows.length) {
    list.insertAdjacentHTML(
      "beforeend",
      `<p class="muted" style="font-size:0.75rem;margin:0.5rem 0 0">${escapeHtml(
        t("budget_recipe_note")
      )}</p>`
    );
  }
}

async function initBudgets() {
  const form = document.getElementById("budgetForm");
  if (!form) return;
  if (!form.elements.period.value) {
    form.elements.period.value = new Date().toISOString().slice(0, 7);
  }
  const branchSelect = document.getElementById("budgetBranch");
  try {
    const res = await fetch("/api/branches", { headers: authHeaders() });
    if (res.ok) {
      const data = await res.json();
      for (const branch of data.branches || []) {
        const option = document.createElement("option");
        option.value = branch.id;
        option.textContent = branch.name;
        branchSelect.appendChild(option);
      }
    }
  } catch (err) {
    /* the budget still works with all branches */
  }

  const showBudgetMsg = (text, isError) => {
    const el = document.getElementById("budgetMsg");
    if (!el) return;
    el.textContent = text;
    el.className = `alert show ${isError ? "alert-error" : "alert-success"}`;
    el.style.display = "block";
    setTimeout(() => {
      el.style.display = "none";
    }, 4000);
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const raw = Object.fromEntries(new FormData(form).entries());
    const amount = Number(raw.amount);
    if (!raw.period || !raw.category || !Number.isFinite(amount) || amount < 0) {
      showBudgetMsg(t("budget_invalid"), true);
      return;
    }
    try {
      const res = await fetch("/api/budgets", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          period: raw.period,
          category: raw.category,
          amount,
          branch_id: raw.branch_id || null,
        }),
      });
      if (handleUnauthorized(res)) return;
      if (!res.ok) {
        showBudgetMsg(t("budget_save_fail"), true);
        return;
      }
      showBudgetMsg(t("budget_saved"), false);
      loadBudgets();
    } catch (err) {
      showBudgetMsg(t("conn_error"), true);
    }
  });

  form.elements.period.addEventListener("change", loadBudgets);
  if (branchSelect) branchSelect.addEventListener("change", loadBudgets);
  loadBudgets();
}

// ---- daily P&L ----

const PL_CATEGORY_KEYS = {
  electricity: "pl_cat_electricity",
  salaries: "pl_cat_salaries",
  rent: "pl_cat_rent",
  utilities: "pl_cat_utilities",
  supplies: "pl_cat_supplies",
  maintenance: "pl_cat_maintenance",
  other: "pl_cat_other",
};

function plDateValue() {
  const input = document.getElementById("plDate");
  if (!input) return "";
  if (!input.value) input.value = new Date().toISOString().slice(0, 10);
  return input.value;
}

// The metric labels name the period, so they never say "today" for a week.
const PL_LABEL_KEYS = {
  plRevenue: { day: "pl_revenue_day", week: "pl_revenue_week", month: "pl_revenue_month" },
  plExpenses: { day: "pl_expenses_day", week: "pl_expenses_week", month: "pl_expenses_month" },
};

function setPlLabel(id, key) {
  const box = document.getElementById(id);
  const el = box && box.querySelector(".metric-label");
  if (!el) return;
  el.setAttribute("data-i18n", key);
  el.textContent = t(key);
}

function applyPlPeriodLabels(period) {
  const key = period === "week" || period === "month" ? period : "day";
  setPlLabel("plRevenue", PL_LABEL_KEYS.plRevenue[key]);
  setPlLabel("plExpenses", PL_LABEL_KEYS.plExpenses[key]);
}

function setPlMetric(id, value) {
  const box = document.getElementById(id);
  if (!box) return;
  const el = box.querySelector(".metric-value");
  if (!el) return;
  el.textContent = Number(value || 0).toFixed(2);
  el.className = Number(value) < 0 ? "metric-value metric-negative" : "metric-value";
}

function showPlMsg(text, isError) {
  const el = document.getElementById("plMsg");
  if (!el) return;
  el.textContent = text;
  el.className = `alert show ${isError ? "alert-error" : "alert-success"}`;
  el.style.display = "block";
  clearTimeout(showPlMsg.timer);
  showPlMsg.timer = setTimeout(() => {
    el.style.display = "none";
  }, 4000);
}

let dailyPlData = null;

// Day, 7 days or the month that ends on the chosen date.
function plQuery() {
  const to = plDateValue();
  const period = (document.getElementById("plPeriod") || {}).value || "day";
  const start = new Date(`${to}T00:00:00Z`);
  if (period === "week") start.setUTCDate(start.getUTCDate() - 6);
  else if (period === "month") start.setUTCDate(1);
  return { from: start.toISOString().slice(0, 10), to, period };
}

function renderPlBudget(data) {
  const box = document.getElementById("plBudget");
  if (!box) return;
  const budget = data.budget || {};
  if (!budget.has_budget) {
    box.textContent = t("pl_budget_none");
    return;
  }
  const line = (labelKey, entry) => {
    if (!entry) return null;
    const sign = Number(entry.variance) > 0 ? "+" : "";
    return `${t(labelKey)}: ${Number(entry.actual).toFixed(2)} / ${Number(entry.budget).toFixed(2)} (${sign}${Number(entry.variance).toFixed(2)})`;
  };
  const parts = [
    line("pl_budget_revenue", budget.revenue),
    line("pl_budget_cogs", budget.food_cost),
    line("pl_budget_expenses", budget.overhead),
  ].filter(Boolean);
  box.textContent = parts.join("  ·  ");
}

function renderPlTrend(data) {
  const box = document.getElementById("plTrend");
  if (!box) return;
  const rows = data.trend || [];
  if (rows.length <= 1) {
    box.innerHTML = "";
    return;
  }
  box.innerHTML =
    `<h3 style="font-size:0.95rem;margin:0 0 0.5rem">${escapeHtml(t("pl_trend"))}</h3>` +
    `<table><thead><tr>
      <th>${escapeHtml(t("date"))}</th>
      <th>${escapeHtml(t("pl_revenue"))}</th>
      <th>${escapeHtml(t("pl_cogs"))}</th>
      <th>${escapeHtml(t("pl_expenses"))}</th>
      <th>${escapeHtml(t("pl_net"))}</th>
    </tr></thead><tbody>` +
    rows
      .map(
        (row) => `<tr>
          <td data-label="${escapeHtml(t("date"))}">${escapeHtml(row.date)}</td>
          <td data-label="${escapeHtml(t("pl_revenue"))}">${Number(row.revenue).toFixed(2)}</td>
          <td data-label="${escapeHtml(t("pl_cogs"))}">${Number(row.cogs).toFixed(2)}</td>
          <td data-label="${escapeHtml(t("pl_expenses"))}">${Number(row.expenses).toFixed(2)}</td>
          <td data-label="${escapeHtml(t("pl_net"))}" class="${Number(row.net_profit) < 0 ? "metric-negative" : ""}">${Number(row.net_profit).toFixed(2)}</td>
        </tr>`
      )
      .join("") +
    "</tbody></table>";
}

async function loadDailyPl() {
  const { from, to, period } = plQuery();
  if (!to) return;
  applyPlPeriodLabels(period);
  const data = await fetchJson(
    withBranch(`/api/reports/daily-pl?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
  );
  if (!data) return;
  const expenses = data.expenses || {};
  dailyPlData = data;
  setPlMetric("plRevenue", data.revenue);
  setPlMetric("plCogs", data.cogs);
  setPlMetric("plGross", data.gross_profit);
  setPlMetric("plExpenses", expenses.total);
  setPlMetric("plElectricity", expenses.electricity);
  const labor = data.labor || {};
  setPlMetric("plLabour", labor.cost);
  setPlMetric("plNet", data.net_profit);
  // Labour comes from shifts, which have no branch, so it stays restaurant-wide.
  // Name that in the label whenever the rest of the card is one branch.
  const laborWide = labor.scope === "restaurant";
  setPlLabel("plLabour", laborWide && data.branch_id ? "pl_labor_all_branches" : "pl_labor");
  const laborBox = document.getElementById("plLaborDetail");
  if (laborBox) {
    laborBox.textContent =
      `${t("pl_labor_detail", {
        hours: labor.hours == null ? "—" : labor.hours,
        pct: labor.pct_of_sales == null ? "—" : labor.pct_of_sales,
        staff: (labor.by_staff || []).length,
      })}` +
      (Number(labor.staff_without_pay) > 0 ? ` — ${t("pl_labor_no_pay")}` : "") +
      (laborWide && data.branch_id ? ` — ${t("pl_labor_scope")}` : "");
  }
  const detail = document.getElementById("plDetail");
  if (detail) {
    detail.textContent = t("pl_detail", {
      orders: data.orders_count,
      margin: data.gross_margin_pct == null ? "—" : data.gross_margin_pct,
      net: data.net_margin_pct == null ? "—" : data.net_margin_pct,
      missing: (data.items_without_recipe || []).length,
    });
  }
  renderPlBudget(data);
  renderPlTrend(data);
  const materials = document.getElementById("plMaterials");
  if (materials) {
    const rows = data.top_materials || [];
    materials.innerHTML = rows.length
      ? `<h3 style="font-size:0.95rem;margin:0 0 0.5rem">${escapeHtml(t("pl_top_materials"))}</h3>` +
        rows
          .map(
            (row) => `<div class="list-row">
              <span>${escapeHtml(row.name)}</span>
              <span class="muted">${Number(row.cost).toFixed(2)}</span>
            </div>`
          )
          .join("")
      : "";
  }
}

async function loadDailyExpenses() {
  const date = plDateValue();
  const box = document.getElementById("plExpenseList");
  if (!date || !box) return;
  const data = await fetchJson(withBranch(`/api/reports/daily-expenses?date=${encodeURIComponent(date)}`));
  const rows = (data && data.expenses) || [];
  box.innerHTML = rows.length
    ? rows
        .map(
          (row) => `<div class="staff-row">
            <span class="grow">${escapeHtml(t(PL_CATEGORY_KEYS[row.category] || "pl_cat_other"))}${
              row.note ? ` — ${escapeHtml(row.note)}` : ""
            }</span>
            <span>${Number(row.amount).toFixed(2)}</span>
            <span class="muted">${escapeHtml(row.branch_name || t("all_branches"))}</span>
            <button class="btn btn-sm btn-danger" type="button" data-pl-delete="${escapeHtml(row.id)}">${escapeHtml(t("delete"))}</button>
          </div>`
        )
        .join("")
    : `<div class="muted" style="font-size:0.85rem">${escapeHtml(t("pl_expenses_empty"))}</div>`;
}

async function refreshDailyPl() {
  await Promise.all([loadDailyPl(), loadDailyExpenses()]);
}

// ---- all branches on one screen (Atlas phase 9) ----

function bcDateValue() {
  const input = document.getElementById("bcDate");
  if (!input) return "";
  if (!input.value) input.value = new Date().toISOString().slice(0, 10);
  return input.value;
}

function bcQuery() {
  const to = bcDateValue();
  const period = (document.getElementById("bcPeriod") || {}).value || "day";
  const start = new Date(`${to}T00:00:00Z`);
  if (period === "week") start.setUTCDate(start.getUTCDate() - 6);
  else if (period === "month") start.setUTCDate(1);
  return { from: start.toISOString().slice(0, 10), to };
}

async function loadBranchComparison() {
  const table = document.getElementById("bcBody");
  if (!table) return;
  const { from, to } = bcQuery();
  if (!to) return;
  const branch = (document.getElementById("bcBranch") || {}).value || "";
  const url =
    `/api/reports/branches?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}` +
    (branch ? `&branch_id=${encodeURIComponent(branch)}` : "");
  const data = await fetchJson(url);
  if (!data) return;
  const money = (value) => Number(value || 0).toFixed(2);
  const rows = data.branches || [];
  table.innerHTML = rows.length
    ? rows
        .map(
          (row) => `<tr>
            <td data-label="${escapeHtml(t("bc_branch"))}">${escapeHtml(row.name)}</td>
            <td data-label="${escapeHtml(t("bc_orders"))}">${Number(row.orders_count || 0)}</td>
            <td data-label="${escapeHtml(t("pl_revenue"))}">${money(row.revenue)}</td>
            <td data-label="${escapeHtml(t("pl_cogs"))}">${money(row.cogs)}</td>
            <td data-label="${escapeHtml(t("pl_gross"))}">${money(row.gross_profit)}</td>
            <td data-label="${escapeHtml(t("pl_expenses"))}">${money(row.expenses)}</td>
            <td data-label="${escapeHtml(t("pl_net"))}" class="${Number(row.net_profit) < 0 ? "metric-negative" : ""}">${money(row.net_profit)}</td>
            <td data-label="${escapeHtml(t("bc_margin"))}">${row.gross_margin_pct == null ? "—" : `${Number(row.gross_margin_pct).toFixed(1)}%`}</td>
            <td data-label="${escapeHtml(t("bc_late"))}">${Number(row.late_tables || 0)}</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="9" class="empty">${escapeHtml(t("bc_none"))}</td></tr>`;
  const totals = data.totals || {};
  const summary = document.getElementById("bcSummary");
  if (summary) {
    summary.textContent = rows.length
      ? t("bc_total", {
          orders: totals.orders_count || 0,
          revenue: money(totals.revenue),
          net: money(totals.net_profit),
          late: totals.late_tables || 0,
        })
      : "";
  }
}

async function initBranchComparison() {
  const card = document.getElementById("branchesCard");
  if (!card) return;
  bcDateValue();
  const select = document.getElementById("bcBranch");
  if (select) {
    try {
      const res = await fetch("/api/branches", { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        for (const branch of data.branches || []) {
          if (branch.is_active === false) continue;
          const option = document.createElement("option");
          option.value = branch.id;
          option.textContent = branch.name;
          select.appendChild(option);
        }
      }
    } catch (err) {
      /* the table still shows every branch from the server */
    }
  }
  if (select) select.addEventListener("change", loadBranchComparison);
  const dateInput = document.getElementById("bcDate");
  if (dateInput) dateInput.addEventListener("change", loadBranchComparison);
  const periodSelect = document.getElementById("bcPeriod");
  if (periodSelect) periodSelect.addEventListener("change", loadBranchComparison);
  const loadBtn = document.getElementById("bcLoadBtn");
  if (loadBtn) loadBtn.addEventListener("click", loadBranchComparison);
  await loadBranchComparison();
}

async function initDailyPl() {
  const card = document.getElementById("dailyPlCard");
  if (!card) return;
  plDateValue();

  const branchSelect = document.getElementById("plExpenseBranch");
  if (branchSelect && branchSelect.options.length === 1) {
    try {
      const res = await fetch("/api/branches", { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        for (const branch of data.branches || []) {
          const option = document.createElement("option");
          option.value = branch.id;
          option.textContent = branch.name;
          branchSelect.appendChild(option);
        }
      }
    } catch (err) {
      /* the expense still works with all branches */
    }
  }

  const dateInput = document.getElementById("plDate");
  if (dateInput) dateInput.addEventListener("change", refreshDailyPl);

  const periodSelect = document.getElementById("plPeriod");
  if (periodSelect) periodSelect.addEventListener("change", refreshDailyPl);

  const pdfBtn = document.getElementById("plPdfBtn");
  if (pdfBtn) {
    pdfBtn.addEventListener("click", () => {
      const { from, to } = plQuery();
      downloadCsv("daily-pl", {
        format: "pdf",
        from,
        to,
        branch_id: (document.getElementById("plExpenseBranch") || {}).value || "",
      });
    });
  }

  const form = document.getElementById("plExpenseForm");
  if (form) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const raw = Object.fromEntries(new FormData(form).entries());
      const amount = Number(raw.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        showPlMsg(t("pl_expense_invalid"), true);
        return;
      }
      try {
        const res = await fetch("/api/reports/daily-expenses", {
          method: "POST",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            date: plDateValue(),
            category: raw.category,
            amount,
            note: raw.note || null,
            branch_id: raw.branch_id || null,
          }),
        });
        if (handleUnauthorized(res)) return;
        if (!res.ok) {
          showPlMsg(t("pl_expense_failed"), true);
          return;
        }
        form.elements.amount.value = "";
        form.elements.note.value = "";
        showPlMsg(t("pl_expense_added"), false);
        refreshDailyPl();
      } catch (err) {
        showPlMsg(t("conn_error"), true);
      }
    });
  }

  const list = document.getElementById("plExpenseList");
  if (list) {
    list.addEventListener("click", async (event) => {
      const btn = event.target.closest("[data-pl-delete]");
      if (!btn) return;
      try {
        const res = await fetch(`/api/reports/daily-expenses/${encodeURIComponent(btn.dataset.plDelete)}`, {
          method: "DELETE",
          headers: authHeaders(),
        });
        if (handleUnauthorized(res)) return;
        if (!res.ok) {
          showPlMsg(t("pl_expense_failed"), true);
          return;
        }
        showPlMsg(t("pl_expense_deleted"), false);
        refreshDailyPl();
      } catch (err) {
        showPlMsg(t("conn_error"), true);
      }
    });
  }

  const download = document.getElementById("plDownloadBtn");
  if (download) {
    download.addEventListener("click", () => {
      if (!dailyPlData) return;
      const d = dailyPlData;
      const lines = [
        ["date", d.date],
        ["revenue", d.revenue],
        ["cogs", d.cogs],
        ["gross_profit", d.gross_profit],
        ["expenses", (d.expenses || {}).total || 0],
        ["electricity", (d.expenses || {}).electricity || 0],
        ["net_profit", d.net_profit],
      ];
      const csv = lines.map((row) => row.join(",")).join("\n") + "\n";
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `daily-pl-${d.from}-${d.to}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    });
  }

  await refreshDailyPl();
}

// Initial load
loadDashboard();
loadReports();

async function downloadCsv(report, params = {}) {
  const url = new URL("/api/reports/export", location.origin);
  url.searchParams.set("report", report);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, value);
    }
  });
  try {
    const res = await fetch(url.toString(), { headers: authHeaders() });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      if (window.RManUI) window.RManUI.toast(t("export_fail"), "error");
      return;
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = `${report}-export.${params.format === "pdf" ? "pdf" : "csv"}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
  } catch (err) {
    if (window.RManUI) window.RManUI.toast(t("ledger_export_fail"), "error");
  }
}

const ledgerBtn = document.getElementById("ledgerDownloadBtn");
if (ledgerBtn) {
  ledgerBtn.addEventListener("click", () => {
    downloadCsv("ledger", {
      format: "csv",
      period: reportPeriod(),
      branch_id: reportBranchId(),
    });
  });
}

const reportDownloadButtons = [
  { id: "salesDownloadBtn", report: "sales" },
  { id: "topItemsDownloadBtn", report: "top-items" },
  { id: "paymentDownloadBtn", report: "payment-breakdown" },
  { id: "slaDownloadBtn", report: "sla" },
  { id: "kpDownloadBtn", report: "kitchen-performance" },
  { id: "cancellationsDownloadBtn", report: "cancellations" },
  { id: "recallsDownloadBtn", report: "recalls" },
  { id: "recallsPdfBtn", report: "recalls", format: "pdf" },
  { id: "salesPdfBtn", report: "sales", format: "pdf" },
];
reportDownloadButtons.forEach(({ id, report, format = "csv" }) => {
  const btn = document.getElementById(id);
  if (btn) {
    btn.addEventListener("click", () => {
      downloadCsv(report, {
        format,
        period: reportPeriod(),
        branch_id: reportBranchId(),
      });
    });
  }
});

const ledgerPrevBtnEl = document.getElementById("ledgerPrevBtn");
if (ledgerPrevBtnEl) {
  ledgerPrevBtnEl.addEventListener("click", () => {
    ledgerOffset = Math.max(0, ledgerOffset - LEDGER_PAGE_SIZE);
    loadLedgerPreview();
  });
}
const ledgerNextBtnEl = document.getElementById("ledgerNextBtn");
if (ledgerNextBtnEl) {
  ledgerNextBtnEl.addEventListener("click", () => {
    ledgerOffset += LEDGER_PAGE_SIZE;
    loadLedgerPreview();
  });
}
document.getElementById("reportPeriod").addEventListener("change", loadReports);

const user = currentUser();
if (user && (user.role === "manager" || user.role === "admin")) {
  initStaff();
  initBranches();
  initBudgets();
  initDailyPl();
  initBranchComparison();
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
  socket.onmessage = (event) => {
    let message = {};
    try {
      message = JSON.parse(event.data);
    } catch (_) {
      /* not JSON: treat as a generic change */
    }
    if (message.type === "print:job_failed") {
      loadOpsHealth();
      return;
    }
    loadDashboard();
  };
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

// Print health has one home: the operations health card. A second red banner
// at the top of the page said the same thing and was easy to miss.
loadOpsHealth();
setInterval(loadOpsHealth, 30000);

// Slow fallback poll in case the socket drops.
setInterval(loadDashboard, 60000);

// Re-render every dynamic block when the language is switched.
if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    loadDashboard();
    loadSubscription();
    loadReports();
    refreshDailyPl();
    if (document.getElementById("staffCard").style.display !== "none") {
      renderStaff();
      loadSchedules();
      loadPayroll();
    }
    if (document.getElementById("branchesCard").style.display !== "none") {
      loadBranches();
    }
    loadOpsHealth();
  });
}
