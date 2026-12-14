"use strict";

const UI = window.AdminUI;

let items = [];
let branches = [];
let invOffset = 0;
const INV_LIMIT = 50;
let invTotal = 0;

// Cross-tab notification: other tabs (e.g. recipes) refresh when unit_cost changes.
let invBroadcast = null;
try {
  if (typeof BroadcastChannel !== "undefined") {
    invBroadcast = new BroadcastChannel("rman-inventory");
  }
} catch (e) {
  invBroadcast = null;
}

const branchName = (id) => {
  const branch = branches.find((b) => b.id === id);
  return branch ? branch.name : "—";
};

function itemChoices() {
  return items.map((item) => ({ value: item.id, label: `${item.name} (${item.unit})` }));
}

function branchChoices() {
  return branches.map((branch) => ({ value: branch.id, label: branch.name }));
}

function renderItems() {
  const body = document.getElementById("itemsBody");
  if (!body) return;
  const pageItems = items.slice(invOffset, invOffset + INV_LIMIT);
  if (pageItems.length === 0) {
    body.innerHTML = `<tr><td colspan="6" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
  } else {
    body.innerHTML = pageItems
      .map(
        (item) => `<tr>
          <td data-label="${escapeHtml(t("name"))}">${escapeHtml(item.name)}</td>
          <td data-label="${escapeHtml(t("inv_qty"))}" class="${item.is_low ? "low" : ""}">${UI.money(item.current_stock)}</td>
          <td data-label="${escapeHtml(t("inv_min"))}">${UI.money(item.minimum_stock)}</td>
          <td data-label="${escapeHtml(t("inv_unit_cost"))}">
            <input type="number" min="0" step="0.01" value="${item.unit_cost != null ? item.unit_cost : ""}" data-unit-cost="${escapeHtml(item.id)}" style="width:90px">
          </td>
          <td data-label="${escapeHtml(t("inv_branch"))}">${escapeHtml(branchName(item.branch_id))}</td>
          <td><span class="badge ${item.is_low ? "warn" : "ok"}">${escapeHtml(
            t(item.is_low ? "inv_low" : "inv_ok")
          )}</span></td>
        </tr>`
      )
      .join("");
  }

  for (const id of ["adjustItem", "transferItem", "poItem", "wasteItem", "countItem"]) {
    UI.fillSelect(document.getElementById(id), itemChoices(), { placeholder: t("inv_choose_item") });
  }
}

function renderSimpleRows(bodyId, rows, cells, emptyText) {
  const body = document.getElementById(bodyId);
  if (!body) return;
  body.innerHTML = rows.length
    ? rows
        .map(
          (row) =>
            `<tr>${cells(row)
              .map(
                (cell) => `<td data-label="${escapeHtml(cell.label)}">${cell.html}</td>`
              )
              .join("")}</tr>`
        )
        .join("")
    : `<tr><td colspan="4" class="empty">${escapeHtml(emptyText)}</td></tr>`;
}

function renderInsights(alerts, reorder, expiring) {
  renderSimpleRows(
    "alertsBody",
    alerts,
    (row) => [
      { label: t("name"), html: escapeHtml(row.name) },
      { label: t("inv_qty"), html: UI.money(row.current_stock) },
      { label: t("inv_min"), html: UI.money(row.minimum_stock) },
    ],
    t("inv_no_alerts")
  );

  renderSimpleRows(
    "reorderBody",
    reorder,
    (row) => [
      { label: t("name"), html: escapeHtml(row.name) },
      { label: t("inv_qty"), html: UI.money(row.current_stock) },
      { label: t("inv_reorder_point"), html: UI.money(row.reorder_point) },
      { label: t("inv_supplier"), html: escapeHtml(row.supplier || "—") },
    ],
    t("inv_no_alerts")
  );

  renderSimpleRows(
    "expiringBody",
    expiring,
    (row) => [
      { label: t("name"), html: escapeHtml(row.name) },
      { label: t("inv_qty"), html: UI.money(row.current_stock) },
      { label: t("inv_expiry"), html: escapeHtml(String(row.expiry_date || "").slice(0, 10)) },
      {
        label: t("inv_days_left"),
        html: escapeHtml(
          Number(row.days_until_expiry) < 0
            ? t("inv_expired")
            : String(row.days_until_expiry)
        ),
      },
    ],
    t("inv_no_alerts")
  );
}

function renderTransactions(rows) {
  const body = document.getElementById("txBody");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows
        .map((row) => {
          const name = (items.find((i) => i.id === row.inventory_item_id) || {}).name || "—";
          const sign = Number(row.qty_change) > 0 ? "+" : "";
          return `<tr>
            <td data-label="${escapeHtml(t("inv_item"))}">${escapeHtml(name)}</td>
            <td data-label="${escapeHtml(t("inv_type"))}">${escapeHtml(row.type)}</td>
            <td data-label="${escapeHtml(t("inv_qty_change"))}">${sign}${UI.money(row.qty_change)}</td>
            <td data-label="${escapeHtml(t("inv_qty_after"))}">${UI.money(row.qty_after)}</td>
            <td data-label="${escapeHtml(t("date"))}">${escapeHtml(String(row.created_at || "").slice(0, 16).replace("T", " "))}</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="5" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

function renderTransfers(rows) {
  const body = document.getElementById("transfersBody");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows
        .map(
          (row) => `<tr>
            <td data-label="${escapeHtml(t("inv_from_branch"))}">${escapeHtml(branchName(row.from_branch_id))}</td>
            <td data-label="${escapeHtml(t("inv_to_branch"))}">${escapeHtml(branchName(row.to_branch_id))}</td>
            <td data-label="${escapeHtml(t("status"))}">${escapeHtml(row.status)}</td>
            <td data-label="${escapeHtml(t("date"))}">${escapeHtml(String(row.created_at || "").slice(0, 16).replace("T", " "))}</td>
            <td>${
              ["completed", "received", "cancelled"].includes(row.status)
                ? ""
                : `<button class="btn btn-sm" data-receive-transfer="${escapeHtml(row.id)}">${escapeHtml(t("inv_receive"))}</button>`
            }</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="5" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

function renderPurchaseOrders(rows) {
  const body = document.getElementById("poBody");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows
        .map(
          (row) => `<tr>
            <td data-label="${escapeHtml(t("inv_supplier"))}">${escapeHtml(row.supplier || "—")}</td>
            <td data-label="${escapeHtml(t("status"))}">${escapeHtml(row.status)}</td>
            <td data-label="${escapeHtml(t("inv_total_cost"))}">${UI.money(row.total_cost)}</td>
            <td data-label="${escapeHtml(t("date"))}">${escapeHtml(String(row.created_at || "").slice(0, 16).replace("T", " "))}</td>
            <td>${
              ["received", "cancelled"].includes(row.status)
                ? ""
                : `<button class="btn btn-sm" data-receive-po="${escapeHtml(row.id)}">${escapeHtml(t("inv_receive"))}</button>`
            }</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="5" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

function renderSuppliers(rows) {
  const body = document.getElementById("suppliersBody");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows
        .map((row) => {
          // Last price per item over time, so a raising price is visible.
          const trend = (row.price_trend || [])
            .slice(-2)
            .map(
              (point) =>
                `${escapeHtml(point.item_name)}: ${UI.money(point.avg_unit_cost)} (${escapeHtml(String(point.date || "").slice(0, 10))})`
            )
            .join(" · ");
          return `<tr>
            <td data-label="المورد">${escapeHtml(row.supplier || "—")}</td>
            <td data-label="أوامر">${Number(row.po_count || 0)}</td>
            <td data-label="مستلمة">${Number(row.received_count || 0)}</td>
            <td data-label="نسبة">${Number(row.received_pct || 0)}%</td>
            <td data-label="التكلفة">${UI.money(row.total_cost)}</td>
            <td data-label="آخر الأسعار">${trend || "—"}</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="6" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

function renderForecast(rows) {
  const body = document.getElementById("forecastBody");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows
        .map(
          (row) => `<tr>
            <td data-label="الصنف">${escapeHtml(row.name)}</td>
            <td data-label="الرصيد">${UI.money(row.current_stock)}</td>
            <td data-label="متوسط يومي">${UI.money(row.avg_daily_usage)}</td>
            <td data-label="أيام متبقية">${row.days_remaining == null ? "—" : row.days_remaining}</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="4" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

function renderInventoryPager() {
  const el = document.getElementById("itemsPager");
  if (!el) return;
  const totalPages = Math.max(1, Math.ceil(invTotal / INV_LIMIT));
  const currentPage = Math.floor(invOffset / INV_LIMIT) + 1;
  el.innerHTML = `
    <button class="btn btn-sm btn-secondary" id="invPrev" ${currentPage <= 1 ? "disabled" : ""}>Prev</button>
    <span class="muted">Page ${currentPage} / ${totalPages} (${invTotal} items)</span>
    <button class="btn btn-sm btn-secondary" id="invNext" ${currentPage >= totalPages ? "disabled" : ""}>Next</button>
  `;
  const prev = document.getElementById("invPrev");
  const next = document.getElementById("invNext");
  if (prev) prev.onclick = () => { if (invOffset > 0) { invOffset = Math.max(0, invOffset - INV_LIMIT); renderItems(); renderInventoryPager(); } };
  if (next) next.onclick = () => { if (invOffset + INV_LIMIT < invTotal) { invOffset += INV_LIMIT; renderItems(); renderInventoryPager(); } };
}

let txOffset = 0;
const TX_LIMIT = 50;
let txTotal = 0;
function renderTransactionsPager(total) {
  txTotal = total || txTotal;
  const el = document.getElementById("txPager");
  if (!el) return;
  const totalPages = Math.max(1, Math.ceil(txTotal / TX_LIMIT));
  const currentPage = Math.floor(txOffset / TX_LIMIT) + 1;
  el.innerHTML = `
    <button class="btn btn-sm btn-secondary" id="txPrev" ${currentPage <= 1 ? "disabled" : ""}>Prev</button>
    <span class="muted">Page ${currentPage} / ${totalPages} (${txTotal} tx)</span>
    <button class="btn btn-sm btn-secondary" id="txNext" ${currentPage >= totalPages ? "disabled" : ""}>Next</button>
  `;
  const prev = document.getElementById("txPrev");
  const next = document.getElementById("txNext");
  if (prev) prev.onclick = () => { if (txOffset > 0) { txOffset = Math.max(0, txOffset - TX_LIMIT); loadTransactionsPage(); } };
  if (next) next.onclick = () => { if (txOffset + TX_LIMIT < txTotal) { txOffset += TX_LIMIT; loadTransactionsPage(); } };
}

async function loadTransactionsPage() {
  const type = (document.getElementById("txTypeFilter") || {}).value || "";
  const itemId = (document.getElementById("txItemFilter") || {}).value || "";
  const from = (document.getElementById("txFrom") || {}).value || "";
  const to = (document.getElementById("txTo") || {}).value || "";
  const params = new URLSearchParams({ limit: TX_LIMIT, offset: txOffset });
  if (type) params.set("type", type);
  if (itemId) params.set("item_id", itemId);
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  const res = await UI.api("GET", `/api/inventory/transactions?${params.toString()}`);
  if (!res.ok) return UI.showMsg("msg", res.error, true);
  const txs = res.data.transactions || [];
  renderTransactions(txs);
  renderTransactionsPager(res.data.total || 0);
  const el = document.getElementById("wasteCost");
  if (el) el.textContent = Number(res.data.waste_cost || 0).toFixed(2);
}

async function loadAll() {
  const [inventory, transactions, transfers, purchaseOrders, branchList, alerts, reorder, expiring, suppliers, forecast] =
    await Promise.all([
      UI.api("GET", "/api/inventory?limit=1000"),
      UI.api("GET", `/api/inventory/transactions?limit=${TX_LIMIT}&offset=${txOffset}`),
      UI.api("GET", "/api/inventory/transfers"),
      UI.api("GET", "/api/inventory/purchase-orders"),
      UI.api("GET", "/api/branches"),
      UI.api("GET", "/api/inventory/alerts"),
      UI.api("GET", "/api/inventory/reorder"),
      UI.api("GET", "/api/inventory/expiring?days=30"),
      UI.api("GET", "/api/inventory/supplier-performance"),
      UI.api("GET", "/api/inventory/forecast"),
    ]);
  items = (inventory.ok && inventory.data.items) || [];
  invTotal = items.length;
  if (invOffset >= items.length) invOffset = 0;
  branches = (branchList.ok && branchList.data.branches) || [];

  UI.fillSelect(document.getElementById("itemBranch"), branchChoices(), {
    placeholder: t("inv_no_branch"),
  });
  const txItem = document.getElementById("txItemFilter");
  if (txItem) {
    UI.fillSelect(txItem, itemChoices(), { placeholder: "الكل" });
  }
  UI.fillSelect(document.getElementById("fromBranch"), branchChoices(), { placeholder: t("inv_choose_branch") });
  UI.fillSelect(document.getElementById("toBranch"), branchChoices(), { placeholder: t("inv_choose_branch") });

  renderItems();
  renderInventoryPager();
  renderTransactions((transactions.ok && transactions.data.transactions) || []);
  renderTransactionsPager(transactions.ok ? (transactions.data.total || 0) : 0);
  renderTransfers((transfers.ok && transfers.data.transfers) || []);
  renderPurchaseOrders((purchaseOrders.ok && purchaseOrders.data.purchase_orders) || []);
  renderSuppliers((suppliers.ok && suppliers.data.suppliers) || []);
  renderForecast((forecast.ok && forecast.data.items) || []);
  renderInsights(
    (alerts.ok && alerts.data.alerts) || [],
    (reorder.ok && reorder.data.items) || [],
    (expiring.ok && expiring.data.items) || []
  );
}

document.getElementById("itemForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const result = await UI.api("POST", "/api/inventory", {
    name: data.name,
    unit: data.unit || "pcs",
    quantity: Number(data.quantity) || 0,
    min_quantity: Number(data.min_quantity) || 0,
    yield_pct: data.yield_pct ? Number(data.yield_pct) : 100,
    purchase_unit: data.purchase_unit || null,
    conversion_factor: data.conversion_factor ? Number(data.conversion_factor) : 1,
    branch_id: data.branch_id || null,
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_saved"));
  event.target.reset();
  loadAll();
});

document.getElementById("adjustForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const qty = Number(data.qty_change);
  if (!data.inventory_item_id || !Number.isFinite(qty) || qty === 0) {
    return UI.showMsg("msg", t("inv_invalid_move"), true);
  }
  const result = await UI.api("POST", "/api/inventory/transactions", {
    inventory_item_id: data.inventory_item_id,
    type: data.type,
    qty_change: qty,
    note: data.note || undefined,
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_saved"));
  event.target.reset();
  loadAll();
});

document.getElementById("wasteForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const qty = Number(data.quantity);
  if (!data.inventory_item_id || !Number.isFinite(qty) || qty <= 0) {
    return UI.showMsg("msg", t("inv_invalid_move"), true);
  }
  const result = await UI.api("POST", "/api/inventory/transactions", {
    inventory_item_id: data.inventory_item_id,
    type: "waste",
    qty_change: -qty,
    note: data.note || undefined,
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_saved"));
  event.target.reset();
  loadAll();
});

document.getElementById("countForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const item = items.find((row) => row.id === data.inventory_item_id);
  const counted = Number(data.counted);
  if (!item || !Number.isFinite(counted) || counted < 0) {
    return UI.showMsg("msg", t("inv_invalid_move"), true);
  }
  const delta = Number((counted - Number(item.current_stock)).toFixed(3));
  if (delta === 0) {
    return UI.showMsg("msg", t("inv_count_same"), true);
  }
  const result = await UI.api("POST", "/api/inventory/transactions", {
    inventory_item_id: item.id,
    type: "count",
    qty_change: delta,
    note: t("inv_count_note"),
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_saved"));
  event.target.reset();
  loadAll();
});

document.getElementById("transferForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  if (!data.from_branch_id || !data.to_branch_id || data.from_branch_id === data.to_branch_id) {
    return UI.showMsg("msg", t("inv_transfer_branches"), true);
  }
  const result = await UI.api("POST", "/api/inventory/transfers", {
    from_branch_id: data.from_branch_id,
    to_branch_id: data.to_branch_id,
    status: "in_transit",
    items: [
      {
        inventory_item_id: data.inventory_item_id,
        quantity: Number(data.quantity),
        from_branch_id: data.from_branch_id,
        to_branch_id: data.to_branch_id,
      },
    ],
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_saved"));
  event.target.reset();
  loadAll();
});

document.getElementById("poForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const result = await UI.api("POST", "/api/inventory/purchase-orders", {
    supplier: data.supplier || null,
    status: "ordered",
    items: [
      {
        inventory_item_id: data.inventory_item_id,
        quantity: Number(data.quantity),
        unit_cost: data.unit_cost ? Number(data.unit_cost) : null,
      },
    ],
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_saved"));
  event.target.reset();
  loadAll();
});

// Dynamic rows: receive a pending transfer / finish a purchase order.
document.getElementById("transfersBody").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-receive-transfer]");
  if (!button) return;
  const result = await UI.api("POST", `/api/inventory/transfers/${button.dataset.receiveTransfer}/receive`);
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_saved"));
  loadAll();
});

document.getElementById("poBody").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-receive-po]");
  if (!button) return;
  const id = button.dataset.receivePo;
  const detail = await UI.api("GET", `/api/inventory/purchase-orders/${id}`);
  if (!detail.ok) return UI.showMsg("msg", detail.error, true);
  const lines = (detail.data.items || [])
    .filter((line) => Number(line.received_quantity) < Number(line.quantity))
    .map((line) => ({
      purchase_order_item_id: line.id,
      received_quantity: Number(line.quantity) - Number(line.received_quantity),
    }));
  if (lines.length === 0) return UI.showMsg("msg", t("inv_po_done"), true);
  const result = await UI.api("POST", `/api/inventory/purchase-orders/${id}/receive`, { items: lines });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_saved"));
  loadAll();
});

document.getElementById("itemsBody").addEventListener("change", async (event) => {
  const input = event.target.closest("[data-unit-cost]");
  if (!input) return;
  const id = input.dataset.unitCost;
  const value = input.value === "" ? null : Number(input.value);
  if (value != null && (!Number.isFinite(value) || value < 0)) {
    return UI.showMsg("msg", t("inv_invalid_move"), true);
  }
  const result = await UI.api("PATCH", `/api/inventory/${id}`, { unit_cost: value });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_saved"));
  if (invBroadcast) {
    try { invBroadcast.postMessage({ type: "unit_cost_changed", id }); } catch (e) {}
  }
  try { localStorage.setItem("rman-inv-unit-cost", String(Date.now())); } catch (e) {}
  loadAll();
});

const txApplyBtn = document.getElementById("txApply");
if (txApplyBtn) {
  txApplyBtn.addEventListener("click", () => {
    txOffset = 0;
    loadTransactionsPage();
  });
}
const txTypeFilter = document.getElementById("txTypeFilter");
if (txTypeFilter) {
  txTypeFilter.addEventListener("change", () => {
    txOffset = 0;
    loadTransactionsPage();
  });
}
const txItemFilter = document.getElementById("txItemFilter");
if (txItemFilter) {
  txItemFilter.addEventListener("change", () => {
    txOffset = 0;
    loadTransactionsPage();
  });
}

if (!UI.currentUser()) {
  window.location.href = "/login.html";
} else {
  loadAll();
}

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    renderItems();
    loadAll();
  });
}
