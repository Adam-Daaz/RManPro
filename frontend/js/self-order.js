(function () {
  "use strict";

  const params = new URLSearchParams(window.location.search);
  const tableId = params.get("table") || params.get("table_id");
  const restaurantId = params.get("restaurant") || params.get("restaurant_id");
  const mode = (params.get("mode") || (tableId ? "table" : "pickup")).toLowerCase();

  const menuEl = document.getElementById("menu");
  const statusEl = document.getElementById("status");
  const confirmEl = document.getElementById("confirm");
  const cartEl = document.getElementById("cart");
  const cartItemsEl = document.getElementById("cartItems");
  const cartTotalEl = document.getElementById("cartTotal");
  const submitBtn = document.getElementById("submitBtn");
  const cartToggleBtn = document.getElementById("cartToggleBtn");
  const tableLabel = document.getElementById("tableLabel");

  if (cartToggleBtn) {
    cartToggleBtn.addEventListener("click", () => {
      const panel = document.getElementById("cartItems");
      if (!panel) return;
      panel.hidden = !panel.hidden;
      cartToggleBtn.setAttribute("aria-expanded", String(!panel.hidden));
    });
  }

  const cart = {}; // itemId -> { item, qty }
  let tableLabelId = ""; // short id shown in the header, "" when there is no table
  let confirmedOrder = null; // order returned by the last accepted submission
  let displayedCategories = null; // last menu payload, re-rendered on a language switch

  function getLang() {
    return window.RManI18n && window.RManI18n.getLang ? window.RManI18n.getLang() : "ar";
  }

  // The menu API serves Arabic names with an English `name_en` beside them.
  function localizedName(entry) {
    return getLang() === "en" && entry.name_en ? entry.name_en : entry.name;
  }

  function renderTableLabel() {
    if (tableLabelId) {
      tableLabel.textContent = t("table_label", { id: tableLabelId });
    } else {
      tableLabel.textContent = t("self_order_title");
    }
  }

  // Written out, not built from the status name: the i18n check reads keys.
  const STATUS_KEYS = {
    pending: "order_status_pending",
    confirmed: "order_status_confirmed",
    preparing: "order_status_preparing",
    ready: "order_status_ready",
    served: "order_status_served",
    paid: "order_status_paid",
    cancelled: "order_status_cancelled",
  };

  function renderConfirmation() {
    if (!confirmedOrder) return;
    const statusKey = STATUS_KEYS[confirmedOrder.status] || null;
    confirmEl.innerHTML =
      '<div class="confirm"><h2>' + t("order_received") + '</h2>' +
      '<p>' + t("order_number", { id: confirmedOrder.id.slice(0, 8) }) + '</p>' +
      '<p>' + t("order_total", { total: Number(confirmedOrder.grand_total).toFixed(2) }) + '</p>' +
      (statusKey
        ? '<p class="order-status">' + t("order_status_line", { status: t(statusKey) }) + '</p>'
        : '') +
      '<p>' + t("preparing_soon") + '</p></div>';
  }

  // The guest keeps the page open, so the status line follows the kitchen.
  let statusTimer = null;
  function stopStatusPolling() {
    if (statusTimer) clearInterval(statusTimer);
    statusTimer = null;
  }

  async function refreshStatus() {
    if (!confirmedOrder) return;
    try {
      const res = await fetch("/api/orders/public/" + confirmedOrder.id);
      if (!res.ok) return;
      const data = await res.json();
      if (!data.order) return;
      confirmedOrder.status = data.order.status;
      confirmedOrder.payment_status = data.order.payment_status;
      renderConfirmation();
      if (["served", "paid", "cancelled"].includes(data.order.status)) stopStatusPolling();
    } catch (e) {
      /* the next tick tries again */
    }
  }

  function startStatusPolling() {
    stopStatusPolling();
    statusTimer = setInterval(refreshStatus, 15000);
    refreshStatus();
  }

  function apiUrl(path) {
    const q = new URLSearchParams();
    if (tableId) q.set("table_id", tableId);
    else if (restaurantId) q.set("restaurant_id", restaurantId);
    return path + (q.toString() ? "?" + q.toString() : "");
  }

  function renderServiceButtons() {
    const main = document.querySelector("main") || document.body;
    const bar = document.createElement("div");
    bar.style.cssText = "display:flex;gap:.5rem;flex-wrap:wrap;margin:1rem 0;";
    const kinds = ["waiter", "bill", "water", "help"];
    const labels = {
      waiter: t("service_waiter") || "طلب نادل",
      bill: t("service_bill") || "طلب حساب",
      water: t("service_water") || "طلب ماء",
      help: t("service_help") || "مساعدة",
    };
    kinds.forEach((kind) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "service-btn";
      btn.textContent = labels[kind];
      btn.addEventListener("click", async () => {
        try {
          await fetch("/api/service-requests/public", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ table_id: tableId, kind }),
          });
          btn.textContent = labels[kind] + " ✓";
          setTimeout(() => (btn.textContent = labels[kind]), 1500);
        } catch (e) {
          /* ignore */
        }
      });
      bar.appendChild(btn);
    });
    main.appendChild(bar);
  }

  async function loadMenu() {
    statusEl.textContent = t("loading_menu");
    try {
      const res = await fetch(apiUrl("/api/menu/public"));
      if (!res.ok) throw new Error("failed to load menu");
      const data = await res.json();
      tableLabelId = data.table_number ? String(data.table_number) : "";
      renderTableLabel();
      if (tableId) renderServiceButtons();
      displayedCategories = data.categories || [];
      renderMenu(displayedCategories);
      statusEl.textContent = "";
    } catch (e) {
      statusEl.textContent = t("menu_load_fail");
    }
  }

  function renderMenu(categories) {
    menuEl.innerHTML = "";
    categories.forEach((cat) => {
      const sec = document.createElement("section");
      sec.className = "cat";
      const h = document.createElement("h2");
      h.textContent = localizedName(cat);
      sec.appendChild(h);
      (cat.items || []).forEach((it) => {
        const row = document.createElement("div");
        row.className = "item";
        row.innerHTML =
          '<div class="meta"><div class="name">' + escapeHtml(localizedName(it)) + '</div>' +
          (it.description ? '<div style="font-size:.85rem;color:var(--muted);">' + escapeHtml(it.description) + '</div>' : '') +
          (it.prep_minutes ? '<div style="font-size:.75rem;color:var(--muted);">' + escapeHtml(t("prep_estimate", { min: it.prep_minutes })) + '</div>' : '') +
          '</div><div class="price">' + Number(it.price).toFixed(2) + '</div>' +
          '<button class="add" data-id="' + it.id + '">+</button>';
        row.querySelector(".add").addEventListener("click", () => addToCart(it));
        sec.appendChild(row);
      });
      menuEl.appendChild(sec);
    });
  }

  function addToCart(item) {
    if (!cart[item.id]) cart[item.id] = { item, qty: 0 };
    cart[item.id].qty += 1;
    renderCart();
  }

  // Change the quantity in place. Zero removes the line, so a guest can fix
  // their order before sending it instead of calling a waiter.
  function changeQty(itemId, delta) {
    const entry = cart[itemId];
    if (!entry) return;
    entry.qty += delta;
    if (entry.qty <= 0) delete cart[itemId];
    renderCart();
  }

  function makeQtyButton(label, text, onClick) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cart-qty-btn";
    btn.setAttribute("aria-label", label);
    btn.textContent = text;
    btn.addEventListener("click", onClick);
    return btn;
  }

  function renderCart() {
    const ids = Object.keys(cart);
    if (ids.length === 0) { cartEl.style.display = "none"; return; }
    cartEl.style.display = "block";
    cartItemsEl.innerHTML = "";
    let total = 0;
    ids.forEach((id) => {
      const c = cart[id];
      const line = c.item.price * c.qty;
      total += line;

      const row = document.createElement("div");
      row.className = "cart-line";

      const name = document.createElement("span");
      name.className = "cart-name";
      name.textContent = localizedName(c.item);
      row.appendChild(name);

      const controls = document.createElement("span");
      controls.className = "cart-controls";
      controls.appendChild(
        makeQtyButton(t("cart_decrease"), "−", () => changeQty(id, -1))
      );
      const qty = document.createElement("b");
      qty.className = "cart-qty";
      qty.textContent = String(c.qty);
      controls.appendChild(qty);
      controls.appendChild(
        makeQtyButton(t("cart_increase"), "+", () => changeQty(id, 1))
      );
      controls.appendChild(
        makeQtyButton(t("cart_remove"), "×", () => changeQty(id, -c.qty))
      );
      row.appendChild(controls);

      const price = document.createElement("span");
      price.className = "cart-line-total";
      price.textContent = line.toFixed(2);
      row.appendChild(price);

      cartItemsEl.appendChild(row);
    });
    cartTotalEl.textContent = total.toFixed(2);
    if (cartToggleBtn) {
      const count = ids.reduce((sum, id) => sum + cart[id].qty, 0);
      cartToggleBtn.textContent = t("self_order_view_cart", { count, total: total.toFixed(2) });
    }
  }

  submitBtn.addEventListener("click", async () => {
    const items = Object.keys(cart).map((id) => ({
      menu_item_id: id,
      quantity: cart[id].qty,
      unit_price: Number(cart[id].item.price),
    }));
    if (items.length === 0) return;
    submitBtn.disabled = true;
    statusEl.textContent = t("sending_order");
    try {
      const body = { items };
      if (mode === "table" && tableId) {
        body.table_id = tableId;
        body.order_type = "dine_in";
      } else {
        body.order_type = "takeaway";
      }
      if (restaurantId) body.restaurant_id = restaurantId;
      const res = await fetch("/api/orders/public", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || "order failed");
      cartEl.style.display = "none";
      const panel = document.getElementById("cartItems");
      if (panel) panel.hidden = true;
      Object.keys(cart).forEach((k) => delete cart[k]);
      confirmedOrder = data.order;
      renderConfirmation();
      startStatusPolling();
      confirmEl.scrollIntoView({ block: "center" });
      statusEl.textContent = "";
    } catch (e) {
      statusEl.textContent = t("order_send_fail", { error: e.message });
    } finally {
      submitBtn.disabled = false;
    }
  });

  // Re-render the text built from data when the language is switched.
  if (window.RManI18n && window.RManI18n.onChange) {
    window.RManI18n.onChange(() => {
      renderTableLabel();
      if (displayedCategories) renderMenu(displayedCategories);
      renderCart();
      renderConfirmation();
    });
  }

  loadMenu();
})();
