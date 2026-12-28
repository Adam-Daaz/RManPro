"use strict";

// One printable card per table. The QR points at the self-order page with the
// table id, so the guest orders without typing anything.

function authHeaders() {
  const token = localStorage.getItem("access_token");
  return token ? { Authorization: "Bearer " + token } : {};
}

function showError(message) {
  const box = document.getElementById("qrMsg");
  if (!box) return;
  box.textContent = message;
  box.hidden = false;
}

async function loadQrCodes() {
  const grid = document.getElementById("qrGrid");
  if (!grid) return;
  try {
    const res = await fetch("/api/tables", { headers: authHeaders() });
    if (res.status === 401) {
      localStorage.removeItem("access_token");
      location.href = "/login.html";
      return;
    }
    if (!res.ok) throw new Error(t("tables_qr_fail"));
    const data = await res.json();
    const tables = data.tables || [];
    if (tables.length === 0) {
      showError(t("tables_qr_empty"));
      return;
    }

    const cards = await Promise.all(
      tables.map(async (table) => {
        const qr = await fetch(
          "/api/tables/" +
            table.id +
            "/qr?origin=" +
            encodeURIComponent(location.origin),
          { headers: authHeaders() }
        );
        if (!qr.ok) return null;
        return Object.assign({}, table, await qr.json());
      })
    );

    grid.innerHTML = "";
    cards.filter(Boolean).forEach((entry) => {
      const card = document.createElement("div");
      card.className = "card" + (entry.table && entry.table.is_late ? " is-late table-late" : "");

      const heading = document.createElement("h3");
      heading.textContent = t("tables_qr_table", { number: entry.table.table_number });
      card.appendChild(heading);

      if (entry.table && entry.table.is_late) {
        const lateBadge = document.createElement("div");
        lateBadge.className = "table-late";
        lateBadge.textContent = t("table_late_badge", { minutes: entry.table.open_minutes });
        card.appendChild(lateBadge);
      }

      const img = document.createElement("img");
      img.src = entry.qr_png;
      img.alt = t("tables_qr_table", { number: entry.table.table_number });
      img.loading = "lazy";
      card.appendChild(img);

      const url = document.createElement("div");
      url.className = "url";
      url.textContent = entry.url;
      card.appendChild(url);

      grid.appendChild(card);
    });
  } catch (err) {
    showError(err.message || t("tables_qr_fail"));
  }
}

const printBtn = document.getElementById("printQrBtn");
if (printBtn) {
  printBtn.addEventListener("click", () => {
    try {
      window.print();
    } catch (err) {
      showError(t("tables_qr_print_fail"));
    }
  });
}

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(loadQrCodes);
}

loadQrCodes();
