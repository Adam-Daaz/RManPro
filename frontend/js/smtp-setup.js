"use strict";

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

const form = document.getElementById("smtpForm");
const msg = document.getElementById("msg");
const passwordHint = document.getElementById("passwordHint");

let storedPassword = false;
// The visible status is re-rendered on a language switch. Server error
// messages are shown verbatim because they are not dictionary keys.
let shownMsg = null;

function renderMsg() {
  if (!shownMsg) return;
  msg.textContent = shownMsg.rawText || t(shownMsg.key);
  msg.className = "alert " + (shownMsg.isError ? "alert-error" : "alert-success");
  msg.style.display = "block";
}

function showMsg(key, isError, rawText) {
  shownMsg = { key, isError, rawText: rawText || null };
  renderMsg();
}

function renderPasswordHint() {
  passwordHint.textContent = t(storedPassword ? "smtp_password_stored" : "smtp_password_hint");
}

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    renderPasswordHint();
    renderMsg();
  });
}

async function loadSettings() {
  try {
    const res = await fetch("/api/settings/smtp", { headers: authHeaders() });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      showMsg("smtp_load_fail", true);
      return;
    }
    const data = await res.json();
    const s = (data && data.smtp) || {};
    form.elements.enabled.value = s.enabled ? "true" : "false";
    form.elements.host.value = s.host || "";
    form.elements.port.value = s.port || "";
    form.elements.secure.value = s.secure ? "true" : "false";
    form.elements.user.value = s.user || "";
    form.elements.from.value = s.from || "";
    storedPassword = !!s.has_password;
    renderPasswordHint();
  } catch (err) {
    showMsg("smtp_load_fail", true);
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = {
    smtp: {
      enabled: form.elements.enabled.value === "true",
      host: form.elements.host.value.trim(),
      port: form.elements.port.value ? Number(form.elements.port.value) : null,
      secure: form.elements.secure.value === "true",
      user: form.elements.user.value.trim(),
      from: form.elements.from.value.trim(),
    },
  };
  const password = form.elements.password.value;
  if (password) payload.smtp.password = password;

  try {
    const res = await fetch("/api/settings/smtp", {
      method: "PATCH",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    if (handleUnauthorized(res)) return;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const serverMessage = data.error && data.error.message;
      showMsg("smtp_save_fail", true, serverMessage);
      return;
    }
    showMsg("smtp_saved", false);
    form.elements.password.value = "";
    if (data.smtp && data.smtp.has_password) storedPassword = true;
    renderPasswordHint();
  } catch (err) {
    showMsg("conn_error", true);
  }
});

document.getElementById("testBtn").addEventListener("click", () => {
  showMsg("smtp_test_unavailable", true);
});

// ---------------------------------------------------------------------------
// Owner alerts: who gets the low-stock email, and a way to prove it arrives.
// ---------------------------------------------------------------------------
const alertsForm = document.getElementById("alertsForm");
const alertMsg = document.getElementById("alertMsg");

function showAlertMsg(key, isError, rawText) {
  alertMsg.textContent = rawText || t(key);
  alertMsg.className = "alert " + (isError ? "alert-error" : "alert-success");
  alertMsg.style.display = "block";
}

async function loadAlerts() {
  try {
    const res = await fetch("/api/settings/alerts", { headers: authHeaders() });
    if (handleUnauthorized(res)) return;
    if (!res.ok) return;
    const data = await res.json();
    const a = (data && data.alerts) || {};
    alertsForm.elements.email.value = a.email || "";
    if (alertsForm.elements.telegram_chat_id) alertsForm.elements.telegram_chat_id.value = a.telegram_chat_id || "";
    if (alertsForm.elements.telegram_bot_token) alertsForm.elements.telegram_bot_token.value = a.telegram_bot_token || "";
    alertsForm.elements.enabled.value = a.enabled === false ? "false" : "true";
    alertsForm.elements.low_stock.value = a.low_stock === false ? "false" : "true";
    alertsForm.elements.overdue.value = a.overdue === false ? "false" : "true";
    alertsForm.elements.overdue_minutes.value = a.overdue_minutes || 20;
    alertsForm.elements.daily_summary.value = a.daily_summary ? "true" : "false";
    alertsForm.elements.shift_summary.value = a.shift_summary === false ? "false" : "true";
    alertsForm.elements.summary_hour.value = a.summary_hour === undefined ? 22 : a.summary_hour;
    alertsForm.elements.service_request.value = a.service_request === false ? "false" : "true";
    alertsForm.elements.service_request_minutes.value = a.service_request_minutes || 10;
    alertsForm.elements.cash_short.value = a.cash_short === false ? "false" : "true";
    if (alertsForm.elements.cash_short_amount) alertsForm.elements.cash_short_amount.value = a.cash_short_amount === undefined ? 0 : a.cash_short_amount;
    if (alertsForm.elements.cash_short_pct) alertsForm.elements.cash_short_pct.value = a.cash_short_pct === undefined ? 0 : a.cash_short_pct;
    alertsForm.elements.margin.value = a.margin === false ? "false" : "true";
    alertsForm.elements.cooldown_minutes.value = a.cooldown_minutes || 60;
  } catch (err) {
    /* the SMTP message above already reports a connection problem */
  }
}

alertsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const res = await fetch("/api/settings/alerts", {
      method: "PATCH",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        email: alertsForm.elements.email.value.trim(),
        telegram_chat_id: alertsForm.elements.telegram_chat_id ? alertsForm.elements.telegram_chat_id.value.trim() : "",
        telegram_bot_token: alertsForm.elements.telegram_bot_token ? alertsForm.elements.telegram_bot_token.value.trim() : "",
        enabled: alertsForm.elements.enabled.value === "true",
        low_stock: alertsForm.elements.low_stock.value === "true",
        overdue: alertsForm.elements.overdue.value === "true",
        overdue_minutes: Number(alertsForm.elements.overdue_minutes.value) || 20,
        daily_summary: alertsForm.elements.daily_summary.value === "true",
        shift_summary: alertsForm.elements.shift_summary.value === "true",
        summary_hour: Number(alertsForm.elements.summary_hour.value) || 0,
        service_request: alertsForm.elements.service_request.value === "true",
        service_request_minutes: Number(alertsForm.elements.service_request_minutes.value) || 10,
        cash_short: alertsForm.elements.cash_short.value === "true",
        cash_short_amount: Number(alertsForm.elements.cash_short_amount.value) || 0,
        cash_short_pct: Number(alertsForm.elements.cash_short_pct.value) || 0,
        margin: alertsForm.elements.margin.value === "true",
        cooldown_minutes: Number(alertsForm.elements.cooldown_minutes.value) || 60,
      }),
    });
    if (handleUnauthorized(res)) return;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showAlertMsg("alerts_save_fail", true, data.error && data.error.message);
      return;
    }
    showAlertMsg("alerts_saved", false);
  } catch (err) {
    showAlertMsg("alerts_save_fail", true);
  }
});

// One sweep on demand: the owner changes the setting and sees what it finds.
const alertRunBtn = document.getElementById("alertRunBtn");
if (alertRunBtn) {
  alertRunBtn.addEventListener("click", async () => {
    alertRunBtn.disabled = true;
    try {
      const res = await fetch("/api/settings/alerts/run", {
        method: "POST",
        headers: authHeaders(),
      });
      if (handleUnauthorized(res)) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showAlertMsg("alerts_run_fail", true, data.error && data.error.message);
        return;
      }
      const result = (data && data.result) || {};
      showAlertMsg(null, false, t("alerts_run_ok", {
        sent: result.sent || 0,
        skipped: result.skipped || 0,
      }));
    } catch (err) {
      showAlertMsg("alerts_run_fail", true);
    } finally {
      alertRunBtn.disabled = false;
    }
  });
}

document.getElementById("alertTestBtn").addEventListener("click", async () => {
  try {
    const res = await fetch("/api/settings/alerts/test", {
      method: "POST",
      headers: authHeaders(),
    });
    if (handleUnauthorized(res)) return;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showAlertMsg("alerts_test_fail", true, data.error && data.error.message);
      return;
    }
    showAlertMsg("alerts_test_ok", false);
  } catch (err) {
    showAlertMsg("alerts_test_fail", true);
  }
});

loadAlerts();

// Guard: only admins may use this page.
(function guard() {
  const token = localStorage.getItem("access_token");
  if (!token) {
    window.location.href = "/login.html";
    return;
  }
  try {
    const base64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    const payload = JSON.parse(atob(padded));
    if (payload.role !== "admin") {
      window.location.href = "/dashboard.html";
    }
  } catch (err) {
    window.location.href = "/login.html";
  }
})();

loadSettings();
// ---------------------------------------------------------------------------
// Currency: default SAR, changeable here.
// ---------------------------------------------------------------------------
const currencyForm = document.getElementById("currencyForm");
const currencyMsg = document.getElementById("currencyMsg");
function showCurrencyMsg(key, isError, rawText) {
  currencyMsg.textContent = rawText || t(key);
  currencyMsg.className = "alert " + (isError ? "alert-error" : "alert-success");
  currencyMsg.style.display = "block";
}
async function loadCurrency() {
  try {
    const res = await fetch("/api/settings/currency", { headers: authHeaders() });
    if (handleUnauthorized(res)) return;
    if (!res.ok) return;
    const data = await res.json();
    if (data.currency && window.RManI18n && window.RManI18n.setCurrency) {
      window.RManI18n.setCurrency(data.currency);
    }
    if (currencyForm && data.currency) {
      const opt = Array.from(currencyForm.elements.currency.options).find((o) => o.value === data.currency);
      if (opt) currencyForm.elements.currency.value = data.currency;
      else {
        const o = document.createElement("option");
        o.value = data.currency;
        o.textContent = data.currency;
        currencyForm.elements.currency.appendChild(o);
        currencyForm.elements.currency.value = data.currency;
      }
    }
  } catch (err) {
    /* ignore */
  }
}
if (currencyForm) {
  currencyForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const res = await fetch("/api/settings/currency", {
        method: "PATCH",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ currency: currencyForm.elements.currency.value }),
      });
      if (handleUnauthorized(res)) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showCurrencyMsg("conn_error", true, data.error && data.error.message);
        return;
      }
      if (data.currency && window.RManI18n && window.RManI18n.setCurrency) {
        window.RManI18n.setCurrency(data.currency);
      }
      showCurrencyMsg("smtp_saved", false);
    } catch (err) {
      showCurrencyMsg("conn_error", true);
    }
  });
  loadCurrency();
}
