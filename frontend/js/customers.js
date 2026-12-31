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
            <td data-label="Segment">${escapeHtml(customer.segment || "new")} (${Number(customer.visits || customer.orders_count || 0)})</td>
            <td><button class="btn btn-sm btn-secondary" data-customer="${escapeHtml(customer.id)}">${escapeHtml(
              t("customers_detail_btn")
            )}</button></td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="5" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

async function loadCustomersList() {
  const query = searchTerm ? `?search=${encodeURIComponent(searchTerm)}&limit=50` : "?limit=50";
  const list = await UI.api("GET", `/api/customers${query}`);
  customers = (list.ok && list.data.customers) || [];
  renderCustomers();
  return list.ok;
}

async function loadCustomersInsights() {
  const insights = await UI.api("GET", "/api/customers/insights");
  if (!insights.ok) return false;
  const aggregate = (insights.data && insights.data.aggregate) || {};
  UI.text("kpiCustomers", aggregate.total_customers || 0);
  UI.text("kpiRevenue", UI.money(aggregate.total_revenue));
  UI.text("kpiPoints", aggregate.total_loyalty_points || 0);
  UI.text("kpiAvg", UI.money(aggregate.avg_customer_spend));
  return true;
}

const CUSTOMERS_SECTIONS = [
  ["list", "customersBody", loadCustomersList],
  ["insights", "customersKpis", loadCustomersInsights],
];
const loadedCustomersSections = new Set();
const customersSectionObserver =
  (typeof IntersectionObserver === "function")
    ? new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const key = entry.target.getAttribute("data-report-section");
          customersSectionObserver.unobserve(entry.target);
          if (key) { loadedCustomersSections.add(key); loadCustomersSection(key); }
        });
      }, { rootMargin: "120px" })
    : null;
let customersGeneration = 0;

function renderCustomersRetry(elId, key) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.innerHTML = `<div class="ui-error-state" role="alert"><span>${escapeHtml(t("load_failed"))}</span> <button type="button" class="btn btn-sm" data-retry-section="${escapeHtml(key)}">${escapeHtml(t("retry"))}</button></div>`;
}

async function loadCustomersSection(key) {
  const entry = CUSTOMERS_SECTIONS.find(([k]) => k === key);
  if (!entry) return;
  const [, elId, loader] = entry;
  const gen = customersGeneration;
  const ok = await loader();
  if (gen !== customersGeneration) return;
  if (ok === false) renderCustomersRetry(elId, key);
}

function scheduleCustomersSection(key, el) {
  if (!el) return;
  if (loadedCustomersSections.has(key)) { loadCustomersSection(key); return; }
  if (!customersSectionObserver) {
    loadedCustomersSections.add(key);
    loadCustomersSection(key);
    return;
  }
  el.setAttribute("data-report-section", key);
  customersSectionObserver.observe(el);
}

async function loadCustomers() {
  customersGeneration += 1;
  CUSTOMERS_SECTIONS.forEach(([key, elId]) => {
    const el = document.getElementById(elId);
    if (el) scheduleCustomersSection(key, el);
    else if (loadedCustomersSections.has(key)) loadCustomersSection(key);
  });
}

document.addEventListener("click", (event) => {
  const btn = event.target && event.target.closest && event.target.closest("[data-retry-section]");
  if (!btn) return;
  const key = btn.getAttribute("data-retry-section");
  if (!CUSTOMERS_SECTIONS.some(([k]) => k === key)) return;
  loadedCustomersSections.add(key);
  loadCustomersSection(key);
});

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

  // editCustomerBtn is wired once at load (see below); selectedId is kept in sync.
}

async function openEditCustomer(id) {
  // Preserve the details card so it survives the modal body being cleared.
  const existingCard = document.getElementById("detailCard");
  if (existingCard) {
    existingCard.style.display = "none";
    const container = document.querySelector(".max") || document.body;
    container.appendChild(existingCard);
  }

  const result = await UI.api("GET", `/api/customers/${id}`);
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  const c = result.data.customer || {};

  const wrap = document.createElement("div");
  wrap.innerHTML = `
    <form id="editCustomerForm" class="form-row" style="flex-direction:column;align-items:stretch;gap:0.6rem">
      <label class="field"><span>${escapeHtml(t("name"))}</span><input name="name" value="${escapeHtml(c.name || "")}" maxlength="100"></label>
      <label class="field"><span>${escapeHtml(t("phone"))}</span><input name="phone" value="${escapeHtml(c.phone || "")}" required maxlength="20"></label>
      <label class="field"><span>${escapeHtml(t("email"))}</span><input name="email" type="email" value="${escapeHtml(c.email || "")}" maxlength="120"></label>
      <label class="field"><span>${escapeHtml(t("customers_address"))}</span><input name="address" value="${escapeHtml(c.address || "")}" maxlength="200"></label>
      <label class="field"><span>${escapeHtml(t("notes"))}</span><input name="notes" value="${escapeHtml(c.notes || "")}" maxlength="200"></label>
      <div class="form-row">
        <button class="btn" type="submit">${escapeHtml(t("save") || "حفظ")}</button>
        <button type="button" class="btn btn-secondary" id="cancelEditCustomer">${escapeHtml(t("customers_cancel"))}</button>
      </div>
    </form>`;

  window.RManModal.open({ title: t("customers_edit"), body: wrap });

  const form = wrap.querySelector("#editCustomerForm");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());
    const payload = {
      name: data.name,
      email: data.email,
      address: data.address,
      notes: data.notes,
    };
    if (data.phone && data.phone.trim()) payload.phone = data.phone.trim();
    const res = await UI.api("PATCH", `/api/customers/${id}`, payload);
    if (!res.ok) return UI.showMsg("msg", res.error, true);
    UI.showMsg("msg", t("customers_updated"));
    await loadCustomers();
    showDetail(id);
  });

  wrap.querySelector("#cancelEditCustomer").addEventListener("click", () => {
    showDetail(id);
  });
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
    address: data.address || undefined,
    notes: data.notes || undefined,
  });
  if (!result.ok) {
    if (window.RManForms) {
      window.RManForms.showFieldError(event.target.querySelector('[name="phone"]'), result.error);
    }
    return UI.showMsg("msg", result.error, true);
  }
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
    if (window.RManForms) {
      window.RManForms.showFieldError(event.target.querySelector('[name="points"]'), t("customers_points_invalid"));
    }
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

const editCustomerBtn = document.getElementById("editCustomerBtn");
if (editCustomerBtn) {
  editCustomerBtn.addEventListener("click", () => {
    if (selectedId) openEditCustomer(selectedId);
  });
}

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
