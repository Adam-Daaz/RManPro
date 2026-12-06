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

let menu = [];

function showMsg(text, isError) {
  const el = document.getElementById("msg");
  el.textContent = text;
  el.className = `alert show ${isError ? "alert-error" : "alert-success"}`;
  clearTimeout(showMsg.timer);
  showMsg.timer = setTimeout(() => {
    el.className = "alert";
  }, 4000);
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: authHeaders(body ? { "Content-Type": "application/json" } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  if (handleUnauthorized(res)) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    showMsg(data.error?.message || "فشل تنفيذ العملية", true);
    return null;
  }
  return data;
}

const STATIONS = [
  { value: "kitchen", label: "المطبخ" },
  { value: "bar", label: "البار" },
  { value: "cashier", label: "الكاشير" },
];

function options(choices, selected) {
  return choices
    .map(
      (c) =>
        `<option value="${escapeHtml(c.value)}"${c.value === selected ? " selected" : ""}>${escapeHtml(c.label)}</option>`
    )
    .join("");
}

function categoryChoices(selected) {
  return options(
    menu.map((c) => ({ value: c.id, label: c.name })),
    selected
  );
}

function renderMenu() {
  const container = document.getElementById("menuList");
  if (menu.length === 0) {
    container.innerHTML = '<div class="empty">لا توجد فئات بعد — أضف فئة أولاً</div>';
    return;
  }
  container.innerHTML = menu
    .map((category) => {
      const items = category.items || [];
      const rows = items.length
        ? items
            .map(
              (item) => `<div class="item-row">
                <input class="name-input" type="text" maxlength="100" value="${escapeHtml(item.name)}" aria-label="اسم الصنف">
                ${item.is_available ? "" : '<span class="unavailable">(غير متاح)</span>'}
                <select class="category-input" aria-label="الفئة">${categoryChoices(category.id)}</select>
                <input class="price-input" type="number" min="0" step="0.01" value="${Number(item.price).toFixed(2)}" aria-label="السعر">
                <button class="btn btn-sm" data-action="save-item" data-item-id="${escapeHtml(item.id)}">حفظ</button>
                <button class="btn btn-sm btn-secondary" data-action="toggle-item" data-item-id="${escapeHtml(item.id)}" data-available="${item.is_available}">
                  ${item.is_available ? "إيقاف" : "تفعيل"}
                </button>
                <button class="btn btn-sm btn-danger" data-action="delete-item" data-item-id="${escapeHtml(item.id)}">حذف</button>
              </div>`
            )
            .join("")
        : '<div class="empty" style="border-top:1px solid #f3f4f6">لا توجد أصناف في هذه الفئة</div>';

      return `<div class="category">
        <div class="category-header">
          <input class="cat-name" type="text" maxlength="100" value="${escapeHtml(category.name)}" aria-label="اسم الفئة">
          <input class="cat-name-en" type="text" maxlength="100" value="${escapeHtml(category.name_en || "")}" placeholder="الاسم بالإنجليزية" aria-label="الاسم بالإنجليزية">
          <select class="cat-station" aria-label="القسم">${options(STATIONS, category.station)}</select>
          <button class="btn btn-sm" data-action="save-category" data-category-id="${escapeHtml(category.id)}">حفظ</button>
          <button class="btn btn-sm btn-danger" data-action="delete-category" data-category-id="${escapeHtml(category.id)}">حذف الفئة</button>
        </div>
        ${rows}
      </div>`;
    })
    .join("");
}

async function loadMenu() {
  const res = await fetch("/api/menu", { headers: authHeaders() });
  if (handleUnauthorized(res)) return;
  if (!res.ok) return;
  const data = await res.json();
  menu = data.categories || [];
  renderMenu();
  document.getElementById("itemCategory").innerHTML = categoryChoices();
}

document.getElementById("menuList").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const { action, itemId, categoryId, available } = button.dataset;

  if (action === "save-category") {
    const header = button.closest(".category-header");
    const name = header.querySelector(".cat-name").value.trim();
    const nameEn = header.querySelector(".cat-name-en").value.trim();
    const station = header.querySelector(".cat-station").value;
    if (!name) {
      showMsg("أدخل اسم الفئة", true);
      return;
    }
    if (await api("PATCH", `/api/menu/categories/${categoryId}`, { name, name_en: nameEn, station })) {
      showMsg("تم تحديث الفئة");
      loadMenu();
    }
    return;
  }

  if (action === "delete-category") {
    if (!confirm("حذف الفئة سيوقف كل أصنافها. متابعة؟")) return;
    if (await api("DELETE", `/api/menu/categories/${categoryId}`)) {
      showMsg("تم حذف الفئة");
      loadMenu();
    }
    return;
  }

  if (action === "delete-item") {
    if (!confirm("حذف هذا الصنف؟")) return;
    if (await api("DELETE", `/api/menu/items/${itemId}`)) {
      showMsg("تم حذف الصنف");
      loadMenu();
    }
    return;
  }

  if (action === "toggle-item") {
    const next = available !== "true";
    // The dedicated switch, not a general item edit: it is the one the kitchen
    // is allowed to use, and it pushes the change to every till.
    if (await api("PATCH", `/api/menu/items/${itemId}/availability`, { is_available: next })) {
      showMsg(next ? "تم تفعيل الصنف" : "تم إيقاف الصنف");
      loadMenu();
    }
    return;
  }

  if (action === "save-item") {
    const row = button.closest(".item-row");
    const name = row.querySelector(".name-input").value.trim();
    const categoryId = row.querySelector(".category-input").value;
    const price = Number(row.querySelector(".price-input").value);
    if (!name) {
      showMsg("أدخل اسم الصنف", true);
      return;
    }
    if (Number.isNaN(price) || price < 0) {
      showMsg("أدخل سعراً صحيحاً", true);
      return;
    }
    if (await api("PATCH", `/api/menu/items/${itemId}`, { name, category_id: categoryId, price })) {
      showMsg("تم تحديث الصنف");
      loadMenu();
    }
  }
});

document.getElementById("categoryForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const data = Object.fromEntries(new FormData(form).entries());
  if (await api("POST", "/api/menu/categories", data)) {
    showMsg("تمت إضافة الفئة");
    form.reset();
    loadMenu();
  }
});

document.getElementById("itemForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const data = Object.fromEntries(new FormData(form).entries());
  const price = Number(data.price);
  if (!data.category_id) {
    showMsg("أضف فئة أولاً", true);
    return;
  }
  if (Number.isNaN(price) || price < 0) {
    showMsg("أدخل سعراً صحيحاً", true);
    return;
  }
  if (await api("POST", "/api/menu/items", { ...data, price })) {
    showMsg("تمت إضافة الصنف");
    form.reset();
    loadMenu();
  }
});

// Role-based access is enforced once by the page guard in nav.js.
if (!currentUser()) {
  window.location.href = "/login.html";
} else {
  document.getElementById("stationSelect").innerHTML = options(STATIONS);
  loadMenu();
}
