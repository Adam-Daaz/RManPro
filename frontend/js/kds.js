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

const SLA_MINUTES = { pending: 5, confirmed: 3, preparing: 10, ready: 5 };

function ageMinutes(order) {
  if (!order.created_at) return 0;
  return Math.floor((Date.now() - new Date(order.created_at).getTime()) / 60000);
}

function isOverdue(order) {
  const threshold = SLA_MINUTES[order.status];
  return threshold != null && ageMinutes(order) >= threshold;
}

function showKdsMessage(text) {
  const box = document.getElementById("kdsMsg");
  if (!box) return;
  box.textContent = text || "";
  box.style.display = text ? "block" : "none";
}

async function setOrderStatus(orderId, status, source) {
  try {
    const res = await fetch(`/api/orders/${orderId}/status`, {
      method: "PATCH",
      headers: { ...authHeaders({ "Content-Type": "application/json" }) },
      body: JSON.stringify({ status, source }),
    });
    if (handleUnauthorized(res)) return;
    if (res.ok) {
      showKdsMessage("");
      loadOrders();
      return;
    }
    showKdsMessage(t("kds_update_failed"));
  } catch (err) {
    showKdsMessage(t("kds_update_failed"));
  }
}

async function recallOrder(orderId) {
  await setOrderStatus(orderId, "preparing", "kds_recall");
}

// The kitchen must be able to move a ticket forward from this screen; without
// these buttons the display was read-only and orders never left `pending`.
const NEXT_STATUS = {
  pending: { status: "confirmed", labelKey: "kds_confirm" },
  confirmed: { status: "preparing", labelKey: "kds_start" },
  preparing: { status: "ready", labelKey: "kds_ready" },
  ready: { status: "served", labelKey: "kds_serve" },
};

// CSP forbids inline handlers, so every node is built here and wired with
// addEventListener. Text goes through textContent, never innerHTML, because
// item names are staff-entered menu text.
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === "text") node.textContent = value;
    else if (key === "className") node.className = value;
    else if (key === "style") node.setAttribute("style", value);
    else if (key === "id") node.id = value;
    else if (key.startsWith("data-")) node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) {
    if (child !== undefined && child !== null) node.append(child);
  }
  return node;
}

function statusLabel(status) {
  return window.RManI18n && window.RManI18n.statusLabel
    ? window.RManI18n.statusLabel(status)
    : status;
}
// Colors come from the theme so the screen stays readable in dark mode.
const statusColors = {
  pending: "var(--muted)",
  confirmed: "var(--text)",
  preparing: "var(--warn)",
  ready: "var(--ok)",
  served: "var(--info)",
  paid: "var(--accent-strong)",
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
    filter.replaceChildren();
    for (const s of ["all", ...stations]) {
      const active = selectedStation === s;
      const button = el("button", {
        text: s === "all" ? t("all_stations") : s,
        className: `station-btn${active ? " active" : ""}`,
      });
      button.addEventListener("click", () => setStation(s));
      filter.append(button);
    }
  }
  const orders = selectedStation === "all"
    ? allOrders
    : allOrders.filter((o) => (o.items || []).some((i) => (i.station || "kitchen") === selectedStation));
  const container = document.getElementById("ordersList");

  container.replaceChildren();

  if (orders.length === 0) {
    const empty = el("div", { className: "no-orders", text: t("no_orders_now") });
    empty.setAttribute("data-i18n", "no_orders_now");
    container.append(empty);
    return;
  }

  // Group orders by status
  const groups = {};
  orders.forEach((o) => {
    if (!groups[o.status]) groups[o.status] = [];
    groups[o.status].push(o);
  });

  const statusOrder = ["pending", "confirmed", "preparing", "ready", "served", "paid"];
  for (const status of statusOrder) {
    const group = groups[status];
    if (!group || group.length === 0) continue;

    const section = el("div", { className: "status-group", style: "margin-bottom:1rem" });
    section.append(
      el("h3", {
        text: statusLabel(status),
        style: `color:${statusColors[status] || "var(--text)"};margin:0.5rem 0`,
      })
    );

    for (const order of group) {
      const overdue = isOverdue(order);
      const age = ageMinutes(order);
      const card = el("div", {
        className: `order-card ${status}${overdue ? " sla-overdue" : ""}`,
        style: `border-color: ${overdue ? "var(--danger)" : statusColors[status] || "var(--border)"};${overdue ? "box-shadow:0 0 0 2px color-mix(in srgb, var(--danger) 35%, transparent)" : ""}`,
      });

      card.append(
        el("div", { className: "order-header" }, [
          el("span", { className: "order-id", text: t("order_no", { id: order.id }) }),
          el("span", { className: "order-status", text: statusLabel(status) }),
          el("span", {
            text: `${age}m`,
            style: `margin-inline-start:auto;font-size:0.75rem;color:${overdue ? "var(--danger)" : "var(--muted)"}`,
          }),
        ])
      );

      const items = el("div", { className: "order-items" });
      const orderItems = order.items || [];
      if (orderItems.length === 0) {
        items.append(el("div", { className: "order-item" }, [el("span", { text: t("items_none") })]));
      } else {
        for (const it of orderItems) {
          items.append(
            el("div", { className: "order-item" }, [
              el("span", { text: it.name || t("item_fallback") }),
              el("span", { className: "order-item-qty", text: t("item_unit", { qty: it.quantity || 1 }) }),
            ])
          );
        }
      }
      card.append(items);

      const next = NEXT_STATUS[status];
      if (next) {
        const nextBtn = el("button", {
          text: t(next.labelKey),
          style: "margin-top:0.5rem;padding:0.3rem 0.6rem;background:var(--ok);color:var(--accent-on);border:none;border-radius:4px;cursor:pointer;font-size:0.8rem",
        });
        nextBtn.addEventListener("click", () => setOrderStatus(order.id, next.status, "kds"));
        card.append(nextBtn);
      }

      if (status === "ready" || status === "served") {
        const recallBtn = el("button", {
          text: t("recall"),
          style: "margin-top:0.5rem;padding:0.3rem 0.6rem;background:var(--danger);color:var(--accent-on);border:none;border-radius:4px;cursor:pointer;font-size:0.8rem",
        });
        recallBtn.addEventListener("click", () => recallOrder(order.id));
        card.append(recallBtn);
      }

      section.append(card);
    }

    container.append(section);
  }
}

// Initial load
loadOrders();

// The header refresh button lost its inline onclick with the CSP fix, so it is
// wired here like every other control on the page.
const refreshBtn = document.getElementById("refreshBtn");
if (refreshBtn) refreshBtn.addEventListener("click", loadOrders);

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