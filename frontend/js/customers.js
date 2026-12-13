"use strict";

const UI = window.AdminUI;

let customers = [];
let selectedId = null;
let searchTerm = "";

function renderCustomers() {
  const body = document.getElementById("customersBody");
  if (!body) return;
  body.innerHTML = customers.length
    ? customers
        .map(
          (customer) => `<tr>
            <td data-label="${escapeHtml(t("name"))}">${escapeHtml(customer.name || "—")}</td>
            <td data-label="${escapeHtml(t("phone"))}">${escapeHtml(customer.phone || "—")}</td>
            <td data-label="${escapeHtml(t("customers_points"))}">${Number(customer.loyalty_points || 0)}</td>
            <td data-label="${escapeHtml(t("customers_spent"))}">${UI.money(customer.total_spent)}</td>
            <td><button class="btn btn-sm btn-secondary" data-customer="${escapeHtml(customer.id)}">${escapeHtml(
              t("customers_detail_btn")
            )}</button></td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="5" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

async function loadCustomers() {
  const query = searchTerm ? `?search=${encodeURIComponent(searchTerm)}&limit=50` : "?limit=50";
  const [list, insights] = await Promise.all([
    UI.api("GET", `/api/customers${query}`),
    UI.api("GET", "/api/customers/insights"),
  ]);
  customers = (list.ok && list.data.customers) || [];
  renderCustomers();

  const aggregate = (insights.ok && insights.data.aggregate) || {};
  UI.text("kpiCustomers", aggregate.total_customers || 0);
  UI.text("kpiRevenue", UI.money(aggregate.total_revenue));
  UI.text("kpiPoints", aggregate.total_loyalty_points || 0);
  UI.text("kpiAvg", UI.money(aggregate.avg_customer_spend));
}

async function showDetail(id) {
  selectedId = id;
  const result = await UI.api("GET", `/api/customers/${id}/insights`);
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  const { customer, insights, recent_orders: recent } = result.data;

  UI.text("detailName", customer.name || "—");
  UI.text("detailPhone", customer.phone || "");
  UI.text(
    "detailStats",
    t("customers_stats", {
      orders: insights ? insights.orders : 0,
      total: UI.money(insights ? insights.total_spent : 0),
      points: customer.loyalty_points || 0,
    })
  );
  document.getElementById("loyaltyCustomer").value = customer.id;

  const list = document.getElementById("detailOrders");
  list.innerHTML = (recent || [])
    .map(
      (order) =>
        `<li>${escapeHtml(String(order.created_at || "").slice(0, 10))} — ${UI.money(order.grand_total)} — ${escapeHtml(
          order.status
        )}</li>`
    )
    .join("");

  const card = document.getElementById("detailCard");
  if (card) {
    card.style.display = "block";
    window.RManModal.open({ title: customer.name || t("customers_detail"), body: card });
  }
}

document.getElementById("searchForm").addEventListener("submit", (event) => {
  event.preventDefault();
  searchTerm = new FormData(event.target).get("search") || "";
  loadCustomers();
});

document.getElementById("customerForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const result = await UI.api("POST", "/api/customers", {
    name: data.name || undefined,
    phone: data.phone,
    email: data.email || undefined,
    notes: data.notes || undefined,
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("customers_created"));
  event.target.reset();
  loadCustomers();
});

document.getElementById("customersBody").addEventListener("click", (event) => {
  const button = event.target.closest("[data-customer]");
  if (button) showDetail(button.dataset.customer);
});

document.getElementById("loyaltyForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  if (!selectedId) return;
  const points = Number(data.points);
  if (!Number.isInteger(points) || points === 0) {
    return UI.showMsg("msg", t("customers_points_invalid"), true);
  }
  const result = await UI.api("POST", `/api/customers/${selectedId}/loyalty`, {
    points,
    reason: data.reason,
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("customers_points_saved"));
  event.target.reset();
  document.getElementById("loyaltyCustomer").value = selectedId;
  loadCustomers();
  showDetail(selectedId);
});

if (!UI.currentUser()) {
  window.location.href = "/login.html";
} else {
  loadCustomers();
}

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    renderCustomers();
    loadCustomers();
  });
}
