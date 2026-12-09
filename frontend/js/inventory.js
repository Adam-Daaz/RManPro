"use strict";

const UI = window.AdminUI;

let items = [];
let branches = [];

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
  if (items.length === 0) {
    body.innerHTML = `<tr><td colspan="5" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
  } else {
    body.innerHTML = items
      .map(
        (item) => `<tr>
          <td data-label="${escapeHtml(t("name"))}">${escapeHtml(item.name)}</td>
          <td data-label="${escapeHtml(t("inv_qty"))}" class="${item.is_low ? "low" : ""}">${UI.money(item.current_stock)}</td>
          <td data-label="${escapeHtml(t("inv_min"))}">${UI.money(item.minimum_stock)}</td>
          <td data-label="${escapeHtml(t("inv_branch"))}">${escapeHtml(branchName(item.branch_id))}</td>
          <td><span class="badge ${item.is_low ? "warn" : "ok"}">${escapeHtml(
            t(item.is_low ? "inv_low" : "inv_ok")
          )}</span></td>
        </tr>`
      )
      .join("");
  }

  for (const id of ["adjustItem", "transferItem", "poItem"]) {
    UI.fillSelect(document.getElementById(id), itemChoices(), { placeholder: t("inv_choose_item") });
  }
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

async function loadAll() {
  const [inventory, transactions, transfers, purchaseOrders, branchList] = await Promise.all([
    UI.api("GET", "/api/inventory"),
    UI.api("GET", "/api/inventory/transactions?limit=50"),
    UI.api("GET", "/api/inventory/transfers"),
    UI.api("GET", "/api/inventory/purchase-orders"),
    UI.api("GET", "/api/branches"),
  ]);
  items = (inventory.ok && inventory.data.items) || [];
  branches = (branchList.ok && branchList.data.branches) || [];

  UI.fillSelect(document.getElementById("itemBranch"), branchChoices(), {
    placeholder: t("inv_no_branch"),
  });
  UI.fillSelect(document.getElementById("fromBranch"), branchChoices(), { placeholder: t("inv_choose_branch") });
  UI.fillSelect(document.getElementById("toBranch"), branchChoices(), { placeholder: t("inv_choose_branch") });

  renderItems();
  renderTransactions((transactions.ok && transactions.data.transactions) || []);
  renderTransfers((transfers.ok && transfers.data.transfers) || []);
  renderPurchaseOrders((purchaseOrders.ok && purchaseOrders.data.purchase_orders) || []);
}

document.getElementById("itemForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const result = await UI.api("POST", "/api/inventory", {
    name: data.name,
    unit: data.unit || "pcs",
    quantity: Number(data.quantity) || 0,
    min_quantity: Number(data.min_quantity) || 0,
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
