"use strict";

const UI = window.AdminUI;

let orders = [];
let selectedId = null;
let statusFilter = "";
let ordersOffset = 0;
const ORDERS_LIMIT = 50;
let ordersTotal = 0;

function renderOrders() {
  const body = document.getElementById("ordersBody");
  if (!body) return;
  const rows = statusFilter ? orders.filter((order) => order.status === statusFilter) : orders;
  body.innerHTML = rows.length
    ? rows
        .map(
          (order) => `<tr>
            <td data-label="${escapeHtml(t("orders_id"))}"><code>${escapeHtml(String(order.id).slice(0, 8))}</code></td>
            <td data-label="${escapeHtml(t("grand_total"))}">${UI.money(order.grand_total)}</td>
            <td data-label="${escapeHtml(t("status"))}"><span class="badge ${escapeHtml(order.status)}">${escapeHtml(order.status)}</span></td>
            <td data-label="${escapeHtml(t("orders_payment"))}"><span class="badge ${escapeHtml(order.payment_status)}">${escapeHtml(order.payment_status)}</span></td>
            <td data-label="${escapeHtml(t("date"))}">${escapeHtml(String(order.created_at || "").slice(0, 16).replace("T", " "))}</td>
            <td><button class="btn btn-sm btn-secondary" data-order="${escapeHtml(order.id)}">${escapeHtml(
              t("orders_select")
            )}</button></td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="6" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

async function loadOrders() {
  const result = await UI.api("GET", `/api/orders?limit=${ORDERS_LIMIT}&offset=${ordersOffset}`);
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  orders = result.data.orders || [];
  ordersTotal = result.data.total != null ? result.data.total : orders.length;
  renderOrders();
  renderOrdersPager();
}

function renderOrdersPager() {
  let el = document.getElementById("ordersPager");
  if (!el) {
    const table = document.querySelector("#ordersBody");
    if (table && table.parentElement) {
      el = document.createElement("div");
      el.id = "ordersPager";
      el.className = "form-row";
      el.style.marginTop = "0.5rem";
      table.parentElement.parentElement.appendChild(el);
    }
  }
  if (!el) return;
  const totalPages = Math.max(1, Math.ceil(ordersTotal / ORDERS_LIMIT));
  const currentPage = Math.floor(ordersOffset / ORDERS_LIMIT) + 1;
  el.innerHTML = `
    <button class="btn btn-sm btn-secondary" id="ordPrev" ${currentPage <= 1 ? "disabled" : ""}>${escapeHtml(t("prev"))}</button>
    <span class="muted">${escapeHtml(
      t("pager_summary", { page: currentPage, pages: totalPages, count: ordersTotal })
    )}</span>
    <button class="btn btn-sm btn-secondary" id="ordNext" ${currentPage >= totalPages ? "disabled" : ""}>${escapeHtml(t("next"))}</button>
  `;
  const prev = document.getElementById("ordPrev");
  const next = document.getElementById("ordNext");
  if (prev) prev.onclick = () => { if (ordersOffset > 0) { ordersOffset = Math.max(0, ordersOffset - ORDERS_LIMIT); loadOrders(); } };
  if (next) next.onclick = () => { if (ordersOffset + ORDERS_LIMIT < ordersTotal) { ordersOffset += ORDERS_LIMIT; loadOrders(); } };
}

function renderSplits(rows) {
  const body = document.getElementById("splitsBody");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows
        .map(
          (split) => `<tr>
            <td data-label="${escapeHtml(t("orders_split_label"))}">${escapeHtml(split.label || "—")}</td>
            <td data-label="${escapeHtml(t("amount"))}">${UI.money(split.amount_due)}</td>
            <td data-label="${escapeHtml(t("status"))}">${escapeHtml(split.status)}</td>
            <td>${
              split.status === "open"
                ? `<button class="btn btn-sm" data-pay-split="${escapeHtml(split.id)}">${escapeHtml(t("orders_pay_split"))}</button>
                   <button class="btn btn-sm btn-danger" data-void-split="${escapeHtml(split.id)}">${escapeHtml(t("delete"))}</button>`
                : ""
            }</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="4" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

function renderRefunds(rows) {
  const list = document.getElementById("refundList");
  if (!list) return;
  list.innerHTML = rows.length
    ? rows
        .map(
          (refund) =>
            `<li>${UI.money(refund.amount)} — ${escapeHtml(refund.status)} — ${escapeHtml(refund.reason_code || "")}</li>`
        )
        .join("")
    : `<li class="muted">${escapeHtml(t("no_data"))}</li>`;
}

async function loadSelected() {
  if (!selectedId) return;
  const [splits, refunds] = await Promise.all([
    UI.api("GET", `/api/orders/${selectedId}/splits`),
    UI.api("GET", "/api/refunds"),
  ]);
  renderSplits((splits.ok && splits.data.splits) || []);
  const mine = ((refunds.ok && refunds.data.refunds) || []).filter((refund) => refund.order_id === selectedId);
  renderRefunds(mine);
}

function selectOrder(id) {
  selectedId = id;
  const order = orders.find((row) => row.id === id);
  const panel = document.getElementById("orderPanel");
  if (panel) panel.style.display = "block";
  UI.text("selectedId", id);
  UI.text(
    "selectedMeta",
    order ? `${UI.money(order.grand_total)} — ${order.status} — ${order.payment_status}` : ""
  );
  loadSelected();
  const panel2 = document.getElementById("orderPanel");
  if (panel2) window.RManModal.open({ title: t("orders_selected"), body: panel2 });
}

async function loadPendingRefunds() {
  const result = await UI.api("GET", "/api/refunds?status=pending");
  const rows = (result.ok && result.data.refunds) || [];
  const body = document.getElementById("pendingRefundsBody");
  body.innerHTML = rows.length
    ? rows
        .map(
          (refund) => `<tr>
            <td data-label="${escapeHtml(t("orders_id"))}"><code>${escapeHtml(String(refund.order_id).slice(0, 8))}</code></td>
            <td data-label="${escapeHtml(t("amount"))}">${UI.money(refund.amount)}</td>
            <td data-label="${escapeHtml(t("reason"))}">${escapeHtml(refund.reason_code || "")}</td>
            <td data-label="${escapeHtml(t("date"))}">${escapeHtml(String(refund.created_at || "").slice(0, 16).replace("T", " "))}</td>
            <td>
              <button class="btn btn-sm" data-approve="${escapeHtml(refund.id)}">${escapeHtml(t("orders_approve"))}</button>
              <button class="btn btn-sm btn-danger" data-reject="${escapeHtml(refund.id)}">${escapeHtml(
                t("orders_reject")
              )}</button>
            </td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="5" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

document.getElementById("statusFilter").addEventListener("change", (event) => {
  statusFilter = event.target.value;
  renderOrders();
});

document.getElementById("refreshBtn").addEventListener("click", () => {
  loadOrders();
  loadPendingRefunds();
  if (selectedId) loadSelected();
  loadPrintRecovery();
});

document.getElementById("ordersBody").addEventListener("click", (event) => {
  const button = event.target.closest("[data-order]");
  if (button) selectOrder(button.dataset.order);
});

document.getElementById("splitForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!selectedId) return UI.showMsg("msg", t("orders_pick_first"), true);
  const data = Object.fromEntries(new FormData(event.target).entries());
  const result = await UI.api("POST", `/api/orders/${selectedId}/splits`, {
    label: data.label,
    type: "amount",
    amount_or_item_ids: { amounts: [Number(data.amount)] },
  });
  if (!result.ok) {
    if (window.RManForms) window.RManForms.showFieldError(event.target.querySelector('[name="amount"]'), result.error);
    return UI.showMsg("msg", result.error, true);
  }
  UI.showMsg("msg", t("orders_split_added"));
  event.target.reset();
  loadSelected();
});

document.getElementById("splitsBody").addEventListener("click", async (event) => {
  const payBtn = event.target.closest("[data-pay-split]");
  if (payBtn) {
    const result = await UI.api("POST", `/api/orders/${selectedId}/splits/${payBtn.dataset.paySplit}/pay`, {
      payment_method: "cash",
    });
    if (!result.ok) return UI.showMsg("msg", result.error, true);
    UI.showMsg("msg", t("orders_split_paid"));
    loadSelected();
    loadOrders();
    return;
  }
  const voidBtn = event.target.closest("[data-void-split]");
  if (voidBtn) {
    if (!confirm(t("orders_void_confirm"))) return;
    const result = await UI.api("DELETE", `/api/orders/${selectedId}/splits/${voidBtn.dataset.voidSplit}`);
    if (!result.ok) return UI.showMsg("msg", result.error, true);
    UI.showMsg("msg", t("orders_split_voided"));
    loadSelected();
  }
});

// Send the invoice to the guest. The invoice is issued on demand first, the
// same way the A4 page does it.
document.getElementById("emailInvoiceBtn").addEventListener("click", async () => {
  if (!selectedId) return UI.showMsg("msg", t("orders_pick_first"), true);
  const email = (document.getElementById("invoiceEmail").value || "").trim();
  if (!email) return UI.showMsg("msg", t("orders_email_required"), true);

  const button = document.getElementById("emailInvoiceBtn");
  button.disabled = true;
  try {
    let result = await UI.api("POST", `/api/orders/${selectedId}/invoice/email`, { to: email });
    if (!result.ok && /not issued/i.test(result.error || "")) {
      await UI.api("POST", `/api/orders/${selectedId}/invoice/issue`);
      result = await UI.api("POST", `/api/orders/${selectedId}/invoice/email`, { to: email });
    }
    if (!result.ok) return UI.showMsg("msg", result.error, true);
    UI.showMsg("msg", t("orders_invoice_sent"));
  } finally {
    button.disabled = false;
  }
});

document.getElementById("refundForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!selectedId) return UI.showMsg("msg", t("orders_pick_first"), true);
  const data = Object.fromEntries(new FormData(event.target).entries());
  const result = await UI.api("POST", `/api/orders/${selectedId}/refund`, {
    amount: Number(data.amount),
    reason: data.reason,
  });
  if (!result.ok) {
    if (window.RManForms) window.RManForms.showFieldError(event.target.querySelector('[name="amount"]'), result.error);
    return UI.showMsg("msg", result.error, true);
  }
  UI.showMsg("msg", t("orders_refund_created"));
  event.target.reset();
  loadSelected();
  loadPendingRefunds();
});

document.getElementById("pendingRefundsBody").addEventListener("click", async (event) => {
  const approve = event.target.closest("[data-approve]");
  const reject = event.target.closest("[data-reject]");
  const button = approve || reject;
  if (!button) return;
  const id = approve ? approve.dataset.approve : reject.dataset.reject;
  const result = await UI.api("PATCH", `/api/refunds/${id}/approve`, { approved: Boolean(approve) });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t(approve ? "orders_refund_approved" : "orders_refund_rejected"));
  loadPendingRefunds();
  if (selectedId) loadSelected();
});

async function loadPrintRecovery() {
  const body = document.getElementById("printRecoveryBody");
  if (!body) return;
  const result = await UI.api("GET", "/api/print/recovery");
  const data = result.ok ? result.data : {};
  const rows = [
    ...((data.failed || []).map((j) => ({ ...j, group: "failed" }))),
    ...((data.stuck || []).map((j) => ({ ...j, group: "stuck" }))),
  ];
  body.innerHTML = rows.length
    ? rows
        .map(
          (job) => `<tr>
            <td data-label="${escapeHtml(t("print_rec_job"))}"><code>${escapeHtml(String(job.id).slice(0, 8))}</code> ${escapeHtml(job.type || "")} / ${escapeHtml(job.station || "")}</td>
            <td data-label="${escapeHtml(t("print_rec_state"))}">${escapeHtml(t(job.group === "stuck" ? "print_rec_stuck" : "print_rec_failed"))}</td>
            <td data-label="${escapeHtml(t("print_rec_attempts"))}">${Number(job.attempts || 0)}</td>
            <td data-label="${escapeHtml(t("print_rec_error"))}">${escapeHtml(job.last_error || "—")}</td>
            <td><button class="btn btn-sm" data-print-retry="${escapeHtml(job.id)}">${escapeHtml(t("print_rec_retry"))}</button></td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="5" class="empty">${escapeHtml(t("print_rec_none"))}</td></tr>`;
}

document.getElementById("printRecoveryBody").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-print-retry]");
  if (!button) return;
  const result = await UI.api("POST", `/api/print/jobs/${button.dataset.printRetry}/retry`);
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("print_rec_done"));
  loadPrintRecovery();
});

document.getElementById("printRecoverAllBtn").addEventListener("click", async () => {
  const result = await UI.api("POST", "/api/print/recovery", {});
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("print_rec_all_done", { count: result.data.recovered || 0 }));
  loadPrintRecovery();
});

if (!UI.currentUser()) {
  window.location.href = "/login.html";
} else {
  loadOrders();
  loadPendingRefunds();
  loadPrintRecovery();
}

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    renderOrders();
    if (selectedId) loadSelected();
  });
}
