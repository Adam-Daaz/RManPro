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

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>\"']/g, (ch) => {
    const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return map[ch];
  });
}

function L(key) {
  return window.RManI18n ? window.RManI18n.t(key) : key;
}

const form = document.getElementById("smtpForm");
const msg = document.getElementById("msg");
const passwordHint = document.getElementById("passwordHint");

let storedPassword = false;
// The visible status is re-rendered on a language switch. Server error
// messages are shown verbatim because they are not dictionary keys.
let shownMsg = null;

function showMsg(key, isError, rawText) {
  shownMsg = { key, isError, rawText: rawText || null };
  msg.textContent = shownMsg.rawText || L(key);
  msg.className = "alert " + (isError ? "alert-error" : "alert-success");
  msg.style.display = "block";
}

function renderPasswordHint() {
  const key = storedPassword ? "smtp_password_stored" : "smtp_password_hint";
  passwordHint.setAttribute("data-i18n", key);
  passwordHint.textContent = L(key);
}

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(() => {
    renderPasswordHint();
    if (shownMsg) msg.textContent = shownMsg.rawText || L(shownMsg.key);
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