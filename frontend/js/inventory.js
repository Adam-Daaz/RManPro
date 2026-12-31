"use strict";

const UI = window.AdminUI;

let items = [];
let branches = [];
let stockRows = [];
let counts = [];
let openCount = null;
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

function countStatusLabel(status) {
  const key = `inv_count_status_${status}`;
  const label = t(key);
  return label && label !== key ? label : status;
}

function typeLabel(type) {
  const key = `inv_type_${type}`;
  const label = t(key);
  return label && label !== key ? label : type;
}

function renderItems() {
  const body = document.getElementById("itemsBody");
  if (!body) return;
  const filterBranch = (document.getElementById("stockBranchFilter") || {}).value || "";
  const rows = filterBranch
    ? stockRows.filter((row) => row.branch_id === filterBranch)
    : stockRows;
  invTotal = rows.length;
  if (invOffset >= rows.length && rows.length > 0) invOffset = 0;
  const pageRows = rows.slice(invOffset, invOffset + INV_LIMIT);
  if (pageRows.length === 0) {
    body.innerHTML = `<tr><td colspan="7" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
  } else {
    body.innerHTML = pageRows
      .map(
        (row) => `<tr>
          <td data-label="${escapeHtml(t("name"))}">${escapeHtml(row.name)}</td>
          <td data-label="${escapeHtml(t("inv_unit"))}">${escapeHtml(row.unit || "—")}</td>
          <td data-label="${escapeHtml(t("inv_branch"))}">${escapeHtml(row.branch_name || branchName(row.branch_id))}</td>
          <td data-label="${escapeHtml(t("inv_qty"))}" class="${row.is_low ? "low" : ""}">${UI.money(row.current_stock)}</td>
          <td data-label="${escapeHtml(t("inv_min"))}">
            <input type="number" min="0" step="0.01" value="${row.minimum_stock != null ? row.minimum_stock : 0}" data-min-stock="${escapeHtml(row.inventory_item_id)}" data-branch="${escapeHtml(row.branch_id)}" style="width:90px">
          </td>
          <td data-label="${escapeHtml(t("inv_unit_cost"))}">
            <input type="number" min="0" step="0.01" value="${row.unit_cost != null ? row.unit_cost : ""}" data-unit-cost="${escapeHtml(row.inventory_item_id)}" style="width:90px">
          </td>
          <td><span class="badge ${row.is_low ? "warn" : "ok"}">${escapeHtml(
            t(row.is_low ? "inv_low" : "inv_ok")
          )}</span></td>
        </tr>`
      )
      .join("");
  }
}

function renderSimpleRows(bodyId, rows, cells, emptyText, colspan) {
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
    : `<tr><td colspan="${colspan || 4}" class="empty">${escapeHtml(emptyText)}</td></tr>`;
}

function renderInsights(alerts, reorder, expiring) {
  renderSimpleRows(
    "alertsBody",
    alerts,
    (row) => [
      { label: t("name"), html: escapeHtml(row.name) },
      { label: t("inv_branch"), html: escapeHtml(row.branch_name || branchName(row.branch_id)) },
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
          const name = row.item_name || (items.find((i) => i.id === row.inventory_item_id) || {}).name || "—";
          const sign = Number(row.qty_change) > 0 ? "+" : "";
          return `<tr>
            <td data-label="${escapeHtml(t("inv_item"))}">${escapeHtml(name)}</td>
            <td data-label="${escapeHtml(t("inv_branch"))}">${escapeHtml(row.branch_name || branchName(row.branch_id))}</td>
            <td data-label="${escapeHtml(t("inv_type"))}">${escapeHtml(typeLabel(row.type))}</td>
            <td data-label="${escapeHtml(t("inv_qty_change"))}">${sign}${UI.money(row.qty_change)}</td>
            <td data-label="${escapeHtml(t("inv_qty_after"))}">${UI.money(row.qty_after)}</td>
            <td data-label="${escapeHtml(t("date"))}">${escapeHtml(String(row.created_at || "").slice(0, 16).replace("T", " "))}</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="6" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

function renderCounts(rows) {
  const body = document.getElementById("countsBody");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows
        .map((row) => {
          const draft = row.status === "draft";
          const actions = [
            `<button class="btn btn-sm btn-secondary" data-open-count="${escapeHtml(row.id)}">${escapeHtml(t("inv_count_open"))}</button>`,
          ];
          if (draft) {
            actions.push(
              `<button class="btn btn-sm" data-post-count="${escapeHtml(row.id)}">${escapeHtml(t("inv_count_post"))}</button>`,
              `<button class="btn btn-sm btn-secondary" data-cancel-count="${escapeHtml(row.id)}">${escapeHtml(t("inv_count_cancel"))}</button>`
            );
          }
          return `<tr>
            <td data-label="${escapeHtml(t("inv_branch"))}">${escapeHtml(row.branch_name || branchName(row.branch_id))}</td>
            <td data-label="${escapeHtml(t("inv_count_date"))}">${escapeHtml(String(row.count_date || "").slice(0, 10))}</td>
            <td data-label="${escapeHtml(t("status"))}">${escapeHtml(countStatusLabel(row.status))}</td>
            <td data-label="${escapeHtml(t("inv_count_items"))}">${Number(row.item_count || 0)}</td>
            <td data-label="${escapeHtml(t("inv_count_counted"))}">${Number(row.counted_count || 0)}</td>
            <td>${actions.join(" ")}</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="6" class="empty">${escapeHtml(t("inv_count_empty"))}</td></tr>`;
}

function renderCountDetail() {
  const panel = document.getElementById("countDetail");
  const title = document.getElementById("countDetailTitle");
  const body = document.getElementById("countDetailBody");
  if (!panel || !title || !body) return;
  if (!openCount) {
    panel.classList.add("hidden");
    return;
  }
  const { count, items: lines } = openCount;
  const draft = count.status === "draft";
  title.textContent = `${t("inv_count_sheet")} — ${count.branch_name || branchName(count.branch_id)} · ${String(count.count_date || "").slice(0, 10)} (${countStatusLabel(count.status)})`;
  body.innerHTML = lines.length
    ? lines
        .map((line) => {
          const book = Number(line.book_quantity || 0);
          const actual = line.actual_quantity;
          const diff = actual == null ? null : Number((Number(actual) - book).toFixed(3));
          const diffText = diff == null ? "—" : `${diff > 0 ? "+" : ""}${UI.money(diff)}`;
          return `<tr>
            <td data-label="${escapeHtml(t("inv_item"))}">${escapeHtml(line.item_name)}</td>
            <td data-label="${escapeHtml(t("inv_unit"))}">${escapeHtml(line.unit || "—")}</td>
            <td data-label="${escapeHtml(t("inv_count_book"))}">${UI.money(book)}</td>
            <td data-label="${escapeHtml(t("inv_count_actual"))}">
              <input type="number" min="0" step="0.001" value="${actual != null ? actual : ""}" data-count-line="${escapeHtml(line.id)}" data-book="${book}" ${draft ? "" : "disabled"} style="width:100px">
            </td>
            <td data-label="${escapeHtml(t("inv_count_diff"))}" data-count-diff="${escapeHtml(line.id)}">${escapeHtml(diffText)}</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="5" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
  for (const id of ["countSaveBtn", "countPostBtn", "countCancelBtn"]) {
    const btn = document.getElementById(id);
    if (btn) btn.classList.toggle("hidden", !draft);
  }
  panel.classList.remove("hidden");
}

function renderPurchaseOrders(rows) {
  const body = document.getElementById("poBody");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows
        .map(
          (row) => `<tr>
            <td data-label="${escapeHtml(t("inv_supplier"))}">${escapeHtml(row.supplier_name || row.supplier || "—")}</td>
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

// The supplier book and the price rows it records at each receipt.
function renderSupplierList(rows) {
  const body = document.getElementById("supplierListBody");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows
        .map(
          (row) => `<tr>
            <td data-label="${escapeHtml(t("inv_supplier_name"))}">${escapeHtml(row.name)}</td>
            <td data-label="${escapeHtml(t("inv_supplier_phone"))}">${escapeHtml(row.phone || "—")}</td>
            <td data-label="${escapeHtml(t("inv_supplier_items"))}">${Number(row.item_count || 0)}</td>
            <td data-label="${escapeHtml(t("inv_supplier_last_price"))}">${row.last_price == null ? "—" : UI.money(row.last_price)}</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="4" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

function renderSupplierPrices(rows) {
  const body = document.getElementById("supplierPricesBody");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows
        .map(
          (row) => `<tr>
            <td data-label="${escapeHtml(t("inv_price_item"))}">${escapeHtml(row.item_name)}</td>
            <td data-label="${escapeHtml(t("inv_price_supplier"))}">${escapeHtml(row.supplier_name)}</td>
            <td data-label="${escapeHtml(t("inv_unit_cost"))}">${UI.money(row.unit_cost)}</td>
            <td data-label="${escapeHtml(t("inv_price_date"))}">${escapeHtml(String(row.recorded_at || "").slice(0, 10))}</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="4" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

function renderSuggestions(rows) {
  const body = document.getElementById("suggestionsBody");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows
        .map(
          (row) => `<tr>
            <td data-label="${escapeHtml(t("name"))}">${escapeHtml(row.name)}</td>
            <td data-label="${escapeHtml(t("inv_branch"))}">${escapeHtml(row.branch_name || branchName(row.branch_id))}</td>
            <td data-label="${escapeHtml(t("inv_qty"))}">${UI.money(row.current_stock)}</td>
            <td data-label="${escapeHtml(t("inv_sug_avg"))}">${UI.money(row.avg_daily_usage)}</td>
            <td data-label="${escapeHtml(t("inv_days_left"))}">${row.days_remaining == null ? "—" : escapeHtml(String(row.days_remaining))}</td>
            <td data-label="${escapeHtml(t("inv_sug_on_order"))}">${UI.money(row.on_order)}</td>
            <td data-label="${escapeHtml(t("inv_sug_qty"))}"><strong>${escapeHtml(String(row.suggested_qty))}</strong> ${escapeHtml(row.unit || "")}</td>
            <td data-label="${escapeHtml(t("inv_supplier"))}">${escapeHtml(row.supplier || "—")}</td>
            <td data-label="${escapeHtml(t("inv_sug_priority"))}">${escapeHtml(t(row.priority === "high" ? "inv_sug_high" : "inv_sug_normal"))}</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="9" class="empty">${escapeHtml(t("inv_sug_none"))}</td></tr>`;
}

function renderForecast(rows) {
  const body = document.getElementById("forecastBody");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows
        .map(
          (row) => `<tr>
            <td data-label="${escapeHtml(t("recipes_item"))}">${escapeHtml(row.name)}</td>
            <td data-label="${escapeHtml(t("inv_qty"))}">${UI.money(row.current_stock)}</td>
            <td data-label="${escapeHtml(t("inv_sug_avg"))}">${UI.money(row.avg_daily_usage)}</td>
            <td data-label="${escapeHtml(t("inv_days_left"))}">${row.days_remaining == null ? "—" : row.days_remaining}</td>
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
    <button class="btn btn-sm btn-secondary" id="invPrev" ${currentPage <= 1 ? "disabled" : ""}>${escapeHtml(t("prev"))}</button>
    <span class="muted">${escapeHtml(
      t("items_pager_summary", { page: currentPage, pages: totalPages, count: invTotal })
    )}</span>
    <button class="btn btn-sm btn-secondary" id="invNext" ${currentPage >= totalPages ? "disabled" : ""}>${escapeHtml(t("next"))}</button>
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
    <button class="btn btn-sm btn-secondary" id="txPrev" ${currentPage <= 1 ? "disabled" : ""}>${escapeHtml(t("prev"))}</button>
    <span class="muted">${escapeHtml(
      t("tx_pager_summary", { page: currentPage, pages: totalPages, count: txTotal })
    )}</span>
    <button class="btn btn-sm btn-secondary" id="txNext" ${currentPage >= totalPages ? "disabled" : ""}>${escapeHtml(t("next"))}</button>
  `;
  const prev = document.getElementById("txPrev");
  const next = document.getElementById("txNext");
  if (prev) prev.onclick = () => { if (txOffset > 0) { txOffset = Math.max(0, txOffset - TX_LIMIT); loadTransactionsPage(); } };
  if (next) next.onclick = () => { if (txOffset + TX_LIMIT < txTotal) { txOffset += TX_LIMIT; loadTransactionsPage(); } };
}

async function loadTransactionsPage() {
  const type = (document.getElementById("txTypeFilter") || {}).value || "";
  const itemId = (document.getElementById("txItemFilter") || {}).value || "";
  const branchId = (document.getElementById("txBranchFilter") || {}).value || "";
  const from = (document.getElementById("txFrom") || {}).value || "";
  const to = (document.getElementById("txTo") || {}).value || "";
  const params = new URLSearchParams({ limit: TX_LIMIT, offset: txOffset });
  if (type) params.set("type", type);
  if (itemId) params.set("item_id", itemId);
  if (branchId) params.set("branch_id", branchId);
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

async function loadStock() {
  const branchId = (document.getElementById("stockBranchFilter") || {}).value || "";
  const params = new URLSearchParams();
  if (branchId) params.set("branch_id", branchId);
  const res = await UI.api("GET", `/api/inventory/stock${params.toString() ? `?${params.toString()}` : ""}`);
  stockRows = (res.ok && res.data.stock) || [];
  renderItems();
  renderInventoryPager();
  return res.ok;
}

async function loadCounts() {
  const res = await UI.api("GET", "/api/inventory/counts");
  counts = (res.ok && res.data.counts) || [];
  renderCounts(counts);
  if (openCount) {
    const fresh = counts.find((c) => c.id === openCount.count.id);
    if (fresh && fresh.status !== openCount.count.status) {
      await openCountDetail(openCount.count.id);
    }
  }
  return res.ok;
}

function fillStaticSelects() {
  const itemOpts = itemChoices();
  const placeholder = { placeholder: t("inv_choose_item") };
  UI.fillSelect(document.getElementById("adjustItem"), itemOpts, placeholder);
  UI.fillSelect(document.getElementById("wasteItem"), itemOpts, placeholder);
  UI.fillSelect(document.getElementById("poItem"), itemOpts, placeholder);
  const txItem = document.getElementById("txItemFilter");
  if (txItem) UI.fillSelect(txItem, itemOpts, { placeholder: t("all") });

  const branchOpts = branchChoices();
  const choose = { placeholder: t("inv_choose_branch") };
  for (const id of ["adjustBranch", "wasteBranch", "countBranch", "poBranch"]) {
    UI.fillSelect(document.getElementById(id), branchOpts, choose);
  }
  UI.fillSelect(document.getElementById("transferToBranch"), branchOpts, choose);
  UI.fillSelect(document.getElementById("stockBranchFilter"), branchOpts, { placeholder: t("inv_all_branches") });
  UI.fillSelect(document.getElementById("txBranchFilter"), branchOpts, { placeholder: t("all") });
  UI.fillSelect(document.getElementById("svBranch"), branchOpts, { placeholder: t("inv_all_branches") });
}

async function loadEssentials() {
  const [inventory, branchList] = await Promise.all([
    UI.api("GET", "/api/inventory?limit=1000"),
    UI.api("GET", "/api/branches"),
  ]);
  items = (inventory.ok && inventory.data.items) || [];
  branches = (branchList.ok && branchList.data.branches) || [];

  // Keep the branch filter selections when the selects are rebuilt.
  const keepStockBranch = (document.getElementById("stockBranchFilter") || {}).value || "";
  const keepTxBranch = (document.getElementById("txBranchFilter") || {}).value || "";
  const keepTxItem = (document.getElementById("txItemFilter") || {}).value || "";
  fillStaticSelects();
  UI.fillSelect(document.getElementById("stockBranchFilter"), branchChoices(), { placeholder: t("inv_all_branches"), selected: keepStockBranch });
  UI.fillSelect(document.getElementById("txBranchFilter"), branchChoices(), { placeholder: t("all"), selected: keepTxBranch });
  if (keepTxItem) {
    UI.fillSelect(document.getElementById("txItemFilter"), itemChoices(), { placeholder: t("all"), selected: keepTxItem });
  }
  renderInventoryPager();
  await loadStock();
}

async function loadPurchaseOrdersSection() {
  const res = await UI.api("GET", "/api/inventory/purchase-orders");
  if (!res.ok) return false;
  renderPurchaseOrders((res.data && res.data.purchase_orders) || []);
  return true;
}

async function loadTransactionsSection() {
  const res = await UI.api("GET", `/api/inventory/transactions?limit=${TX_LIMIT}&offset=${txOffset}`);
  if (!res.ok) return false;
  renderTransactions((res.data && res.data.transactions) || []);
  renderTransactionsPager(res.data ? (res.data.total || 0) : 0);
  const el = document.getElementById("wasteCost");
  if (el) el.textContent = Number((res.data && res.data.waste_cost) || 0).toFixed(2);
  return true;
}

async function loadCountsSection() {
  const res = await UI.api("GET", "/api/inventory/counts");
  if (!res.ok) return false;
  counts = (res.data && res.data.counts) || [];
  renderCounts(counts);
  if (openCount) {
    const fresh = counts.find((c) => c.id === openCount.count.id);
    if (fresh && fresh.status !== openCount.count.status) {
      await openCountDetail(openCount.count.id);
    }
  }
  return true;
}

async function loadInsightsSection() {
  const [alerts, reorder, expiring] = await Promise.all([
    UI.api("GET", "/api/inventory/alerts"),
    UI.api("GET", "/api/inventory/reorder"),
    UI.api("GET", "/api/inventory/expiring?days=30"),
  ]);
  if (!alerts.ok && !reorder.ok && !expiring.ok) return false;
  renderInsights(
    (alerts.ok && alerts.data.alerts) || [],
    (reorder.ok && reorder.data.items) || [],
    (expiring.ok && expiring.data.items) || []
  );
  return true;
}

async function loadSuppliersSection() {
  const [suppliers, book, prices] = await Promise.all([
    UI.api("GET", "/api/inventory/suppliers"),
    UI.api("GET", "/api/inventory/supplier-performance"),
    UI.api("GET", "/api/inventory/supplier-prices?limit=50"),
  ]);
  if (!suppliers.ok && !book.ok && !prices.ok) return false;
  renderSuppliers((suppliers.ok && suppliers.data.suppliers) || []);
  renderSupplierList((book.ok && book.data.suppliers) || []);
  renderSupplierPrices((prices.ok && prices.data.prices) || []);
  return true;
}

async function loadForecastSection() {
  const res = await UI.api("GET", "/api/inventory/forecast");
  if (!res.ok) return false;
  renderForecast((res.data && res.data.items) || []);
  return true;
}

async function loadSuggestionsSection() {
  const res = await UI.api("GET", "/api/inventory/suggestions");
  if (!res.ok) return false;
  renderSuggestions((res.data && res.data.items) || []);
  return true;
}

const INVENTORY_SECTIONS = [
  ["stock", "itemsBody", loadStock],
  ["transactions", "txBody", loadTransactionsSection],
  ["counts", "countsBody", loadCountsSection],
  ["purchaseOrders", "poBody", loadPurchaseOrdersSection],
  ["insights", "alertsBody", loadInsightsSection],
  ["suppliers", "suppliersBody", loadSuppliersSection],
  ["forecast", "forecastBody", loadForecastSection],
  ["suggestions", "suggestionsBody", loadSuggestionsSection],
];

const loadedInventorySections = new Set();
const inventorySectionObserver =
  (typeof IntersectionObserver === "function")
    ? new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const key = entry.target.getAttribute("data-report-section");
          inventorySectionObserver.unobserve(entry.target);
          if (key) {
            loadedInventorySections.add(key);
            loadInventorySection(key);
          }
        });
      }, { rootMargin: "120px" })
    : null;

let inventoryGeneration = 0;
let inventoryAbort = null;

function renderInventoryRetry(elId, key) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.innerHTML =
    `<div class="ui-error-state" role="alert"><span>${escapeHtml(t("load_failed"))}</span> ` +
    `<button type="button" class="btn btn-sm" data-retry-section="${escapeHtml(key)}">${escapeHtml(t("retry"))}</button></div>`;
}

async function loadInventorySection(key) {
  const entry = INVENTORY_SECTIONS.find(([k]) => k === key);
  if (!entry) return;
  const [, elId, loader] = entry;
  const gen = inventoryGeneration;
  const ok = await loader();
  if (gen !== inventoryGeneration) return;
  if (ok === false) renderInventoryRetry(elId, key);
}

function scheduleInventorySection(key, el) {
  if (loadedInventorySections.has(key)) { loadInventorySection(key); return; }
  if (!inventorySectionObserver) {
    loadedInventorySections.add(key);
    loadInventorySection(key);
    return;
  }
  el.setAttribute("data-report-section", key);
  inventorySectionObserver.observe(el);
}

async function loadInventory() {
  inventoryGeneration += 1;
  if (inventoryAbort) inventoryAbort.abort();
  inventoryAbort = (typeof AbortController === "function") ? new AbortController() : null;
  await loadEssentials();
  INVENTORY_SECTIONS.forEach(([key, elId]) => {
    const el = document.getElementById(elId);
    if (el) scheduleInventorySection(key, el);
    else if (loadedInventorySections.has(key)) loadInventorySection(key);
  });
}

document.addEventListener("click", (event) => {
  const btn = event.target && event.target.closest && event.target.closest("[data-retry-section]");
  if (!btn) return;
  const key = btn.getAttribute("data-retry-section");
  if (!INVENTORY_SECTIONS.some(([k]) => k === key)) return;
  loadedInventorySections.add(key);
  loadInventorySection(key);
});

async function loadAll() { await loadInventory(); }

const supplierForm = document.getElementById("supplierForm");
if (supplierForm) {
  supplierForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(supplierForm).entries());
    if (!String(data.name || "").trim()) return UI.showMsg("msg", t("inv_supplier_add_fail"), true);
    const result = await UI.api("POST", "/api/inventory/suppliers", {
      name: String(data.name).trim(),
      phone: data.phone || null,
      email: data.email || null,
    });
    if (!result.ok) return UI.showMsg("msg", result.error, true);
    supplierForm.reset();
    UI.showMsg("msg", t("inv_supplier_added"));
    loadAll();
  });
}

const suggestOrderBtn = document.getElementById("suggestOrderBtn");
if (suggestOrderBtn) {
  suggestOrderBtn.addEventListener("click", async () => {
    const result = await UI.api("POST", "/api/inventory/suggestions/order", {});
    if (!result.ok) return UI.showMsg("msg", result.error, true);
    const created = (result.data.created || []).length;
    UI.showMsg("msg", t("inv_sug_created", { count: created }));
    loadAll();
  });
}

document.getElementById("itemForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const result = await UI.api("POST", "/api/inventory", {
    name: data.name,
    unit: data.unit || "pcs",
    yield_pct: data.yield_pct ? Number(data.yield_pct) : 100,
    purchase_unit: data.purchase_unit || null,
    conversion_factor: data.conversion_factor ? Number(data.conversion_factor) : 1,
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_saved"));
  event.target.reset();
  loadAll();
});

const txTypeSelect = document.getElementById("txType");
function syncTransferField() {
  const field = document.getElementById("transferToField");
  const to = document.getElementById("transferToBranch");
  if (!field || !txTypeSelect) return;
  const isTransfer = txTypeSelect.value === "transfer";
  field.classList.toggle("hidden", !isTransfer);
  if (to) to.required = isTransfer;
}
if (txTypeSelect) txTypeSelect.addEventListener("change", syncTransferField);

document.getElementById("adjustForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const qty = Number(data.qty_change);
  if (!data.inventory_item_id || !data.branch_id) {
    return UI.showMsg("msg", t("inv_invalid_move"), true);
  }
  if (!Number.isFinite(qty) || qty === 0) {
    return UI.showMsg("msg", t("inv_invalid_move"), true);
  }
  let result;
  if (data.type === "transfer") {
    if (!data.to_branch_id || data.to_branch_id === data.branch_id) {
      return UI.showMsg("msg", t("inv_transfer_branches"), true);
    }
    result = await UI.api("POST", "/api/inventory/transfers", {
      from_branch_id: data.branch_id,
      to_branch_id: data.to_branch_id,
      status: "completed",
      items: [{ inventory_item_id: data.inventory_item_id, quantity: Math.abs(qty) }],
    });
  } else {
    result = await UI.api("POST", "/api/inventory/transactions", {
      inventory_item_id: data.inventory_item_id,
      branch_id: data.branch_id,
      type: data.type,
      qty_change: qty,
      note: data.note || undefined,
    });
  }
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_saved"));
  event.target.reset();
  syncTransferField();
  loadAll();
});

document.getElementById("wasteForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const qty = Number(data.quantity);
  if (!data.inventory_item_id || !data.branch_id) {
    return UI.showMsg("msg", t("inv_invalid_move"), true);
  }
  if (!Number.isFinite(qty) || qty <= 0) {
    return UI.showMsg("msg", t("inv_invalid_move"), true);
  }
  const result = await UI.api("POST", "/api/inventory/transactions", {
    inventory_item_id: data.inventory_item_id,
    branch_id: data.branch_id,
    type: "waste",
    qty_change: -qty,
    note: data.note || undefined,
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_saved"));
  event.target.reset();
  loadAll();
});

async function openCountDetail(id) {
  const res = await UI.api("GET", `/api/inventory/counts/${id}`);
  if (!res.ok) return UI.showMsg("msg", res.error, true);
  openCount = { count: res.data.count, items: res.data.items || [] };
  renderCountDetail();
}

async function saveCountLines() {
  if (!openCount) return { ok: false, error: t("inv_count_empty") };
  const lines = Array.from(document.querySelectorAll("[data-count-line]")).map((input) => ({
    id: input.dataset.countLine,
    actual_quantity: input.value === "" ? null : Number(input.value),
  }));
  for (const line of lines) {
    if (line.actual_quantity != null && (!Number.isFinite(line.actual_quantity) || line.actual_quantity < 0)) {
      return { ok: false, error: t("inv_invalid_move") };
    }
  }
  const res = await UI.api("PATCH", `/api/inventory/counts/${openCount.count.id}`, { items: lines });
  if (!res.ok) return res;
  openCount = { count: res.data.count, items: res.data.items || [] };
  renderCountDetail();
  return res;
}

document.getElementById("countCreateForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  if (!data.branch_id) {
    return UI.showMsg("msg", t("inv_choose_branch"), true);
  }
  const result = await UI.api("POST", "/api/inventory/counts", {
    branch_id: data.branch_id,
    count_date: data.count_date || undefined,
    notes: data.notes || undefined,
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_count_created"));
  event.target.reset();
  openCount = { count: result.data.count, items: result.data.items || [] };
  renderCountDetail();
  loadAll();
});

document.getElementById("countsBody").addEventListener("click", async (event) => {
  const openBtn = event.target.closest("[data-open-count]");
  if (openBtn) return openCountDetail(openBtn.dataset.openCount);
  const postBtn = event.target.closest("[data-post-count]");
  if (postBtn) {
    const result = await UI.api("POST", `/api/inventory/counts/${postBtn.dataset.postCount}/post`);
    if (!result.ok) return UI.showMsg("msg", result.error, true);
    UI.showMsg("msg", t("inv_count_posted"));
    if (openCount && openCount.count.id === postBtn.dataset.postCount) {
      openCount = { count: result.data.count, items: result.data.items || [] };
      renderCountDetail();
    }
    return loadAll();
  }
  const cancelBtn = event.target.closest("[data-cancel-count]");
  if (cancelBtn) {
    const result = await UI.api("POST", `/api/inventory/counts/${cancelBtn.dataset.cancelCount}/cancel`);
    if (!result.ok) return UI.showMsg("msg", result.error, true);
    UI.showMsg("msg", t("inv_count_cancelled"));
    if (openCount && openCount.count.id === cancelBtn.dataset.cancelCount) {
      openCount = null;
      renderCountDetail();
    }
    return loadAll();
  }
});

document.getElementById("countDetailBody").addEventListener("input", (event) => {
  const input = event.target.closest("[data-count-line]");
  if (!input) return;
  const book = Number(input.dataset.book || 0);
  const cell = document.querySelector(`[data-count-diff="${input.dataset.countLine}"]`);
  if (!cell) return;
  if (input.value === "" || !Number.isFinite(Number(input.value))) {
    cell.textContent = "—";
    return;
  }
  const diff = Number((Number(input.value) - book).toFixed(3));
  cell.textContent = `${diff > 0 ? "+" : ""}${UI.money(diff)}`;
});

document.getElementById("countSaveBtn").addEventListener("click", async () => {
  const res = await saveCountLines();
  if (!res.ok) return UI.showMsg("msg", res.error, true);
  UI.showMsg("msg", t("inv_saved"));
});

document.getElementById("countPostBtn").addEventListener("click", async () => {
  if (!openCount) return;
  const saved = await saveCountLines();
  if (!saved.ok) return UI.showMsg("msg", saved.error, true);
  const result = await UI.api("POST", `/api/inventory/counts/${openCount.count.id}/post`);
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_count_posted"));
  openCount = { count: result.data.count, items: result.data.items || [] };
  renderCountDetail();
  loadAll();
});

document.getElementById("countCancelBtn").addEventListener("click", async () => {
  if (!openCount) return;
  const result = await UI.api("POST", `/api/inventory/counts/${openCount.count.id}/cancel`);
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("inv_count_cancelled"));
  openCount = null;
  renderCountDetail();
  loadAll();
});

document.getElementById("countCloseBtn").addEventListener("click", () => {
  openCount = null;
  renderCountDetail();
});

// ---- stock variance (Atlas phase 1) ----

function svDate(value) {
  return String(value || "").slice(0, 10);
}

function svDefaultRange() {
  const from = document.getElementById("svFrom");
  const to = document.getElementById("svTo");
  const today = new Date().toISOString().slice(0, 10);
  if (to && !to.value) to.value = today;
  if (from && !from.value) {
    const start = new Date();
    start.setDate(start.getDate() - 6);
    from.value = start.toISOString().slice(0, 10);
  }
  return { from: from ? from.value : today, to: to ? to.value : today };
}

function svNumber(value) {
  return value == null ? "—" : UI.money(value);
}

function renderStockVariance(data) {
  const body = document.getElementById("svBody");
  const summary = document.getElementById("svSummary");
  if (summary) {
    const s = (data && data.summary) || {};
    summary.textContent = t("sv_summary", {
      measured: s.measured_items || 0,
      missing: svNumber(s.missing_value || 0),
      surplus: svNumber(Math.abs(s.surplus_value || 0)),
      skipped: s.unmeasured_items || 0,
    });
  }
  if (!body) return;
  const rows = (data && data.rows) || [];
  body.innerHTML = rows.length
    ? rows
        .map((row) => {
          const value = row.measured ? Number(row.variance_value || 0) : null;
          const colour = value == null ? "" : value > 0 ? "color:#c0392b" : value < 0 ? "color:#2e7d32" : "";
          return `<tr>
            <td data-label="${escapeHtml(t("inv_item"))}">${escapeHtml(row.item)}</td>
            <td data-label="${escapeHtml(t("sv_opening"))}">${svNumber(row.opening)}</td>
            <td data-label="${escapeHtml(t("sv_received"))}">${svNumber(row.received)}</td>
            <td data-label="${escapeHtml(t("sv_theoretical"))}">${svNumber(row.theoretical)}</td>
            <td data-label="${escapeHtml(t("sv_closing"))}">${svNumber(row.closing)}</td>
            <td data-label="${escapeHtml(t("sv_actual"))}">${svNumber(row.actual)}</td>
            <td data-label="${escapeHtml(t("sv_variance"))}">${row.measured ? `${Number(row.variance_qty) > 0 ? "+" : ""}${UI.money(row.variance_qty)}` : escapeHtml(t("sv_not_measured"))}</td>
            <td data-label="${escapeHtml(t("sv_value"))}" style="${colour}">${row.measured ? UI.money(value) : "—"}</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="8" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

async function loadStockVariance() {
  const { from, to } = svDefaultRange();
  const branch = (document.getElementById("svBranch") || {}).value || "";
  const query = new URLSearchParams({ from, to });
  if (branch) query.set("branch_id", branch);
  const res = await UI.api("GET", `/api/reports/stock-variance?${query.toString()}`);
  if (!res.ok) return UI.showMsg("msg", res.error, true);
  renderStockVariance(res.data);
}

const svRunBtn = document.getElementById("svRunBtn");
if (svRunBtn) {
  svRunBtn.addEventListener("click", () => {
    loadStockVariance();
  });
}

const svBranch = document.getElementById("svBranch");
if (svBranch) {
  svBranch.addEventListener("change", () => {
    loadStockVariance();
  });
}

const svDownloadBtn = document.getElementById("svDownloadBtn");
if (svDownloadBtn) {
  svDownloadBtn.addEventListener("click", async () => {
    const { from, to } = svDefaultRange();
    const branch = (document.getElementById("svBranch") || {}).value || "";
    const query = new URLSearchParams({ report: "stock-variance", format: "csv", from, to });
    if (branch) query.set("branch_id", branch);
    try {
      const res = await fetch(`/api/reports/export?${query.toString()}`, { headers: authHeaders() });
      if (handleUnauthorized(res)) return;
      if (!res.ok) return UI.showMsg("msg", t("export_fail"), true);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `stock-variance-${from}-${to}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      UI.showMsg("msg", t("conn_error"), true);
    }
  });
}

svDefaultRange();

document.getElementById("poForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  if (!data.branch_id) {
    return UI.showMsg("msg", t("inv_choose_branch"), true);
  }
  const result = await UI.api("POST", "/api/inventory/purchase-orders", {
    supplier: data.supplier || null,
    status: "ordered",
    branch_id: data.branch_id,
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
  const minInput = event.target.closest("[data-min-stock]");
  if (minInput) {
    const value = Number(minInput.value);
    if (!Number.isFinite(value) || value < 0) {
      return UI.showMsg("msg", t("inv_invalid_move"), true);
    }
    const result = await UI.api("PATCH", "/api/inventory/stock", {
      inventory_item_id: minInput.dataset.minStock,
      branch_id: minInput.dataset.branch,
      min_quantity: value,
    });
    if (!result.ok) return UI.showMsg("msg", result.error, true);
    UI.showMsg("msg", t("inv_saved"));
    return loadAll();
  }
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
const txBranchFilter = document.getElementById("txBranchFilter");
if (txBranchFilter) {
  txBranchFilter.addEventListener("change", () => {
    txOffset = 0;
    loadTransactionsPage();
  });
}
const stockBranchFilter = document.getElementById("stockBranchFilter");
if (stockBranchFilter) {
  stockBranchFilter.addEventListener("change", () => {
    invOffset = 0;
    loadStock();
  });
}

syncTransferField();

if (!UI.currentUser()) {
  window.location.href = "/login.html";
} else {
  loadAll();
}

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    renderItems();
    renderCountDetail();
    loadAll();
  });
}
