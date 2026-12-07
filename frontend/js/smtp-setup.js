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

const form = document.getElementById("smtpForm");
const msg = document.getElementById("msg");

function showMsg(text, isError) {
  msg.textContent = text;
  msg.className = "alert " + (isError ? "alert-error" : "alert-success");
  msg.style.display = "block";
}

async function loadSettings() {
  try {
    const res = await fetch("/api/settings/smtp", { headers: authHeaders() });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      showMsg("تعذر تحميل الإعدادات", true);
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
    if (s.has_password) {
      document.getElementById("passwordHint").textContent = "كلمة مرور مخزنة. اترك الحقل فارغاً للإبقاء عليها.";
    }
  } catch (err) {
    showMsg("تعذر تحميل الإعدادات", true);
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
      showMsg(data.error?.message || "فشل الحفظ", true);
      return;
    }
    showMsg("تم حفظ الإعدادات", false);
    form.elements.password.value = "";
    if (data.smtp && data.smtp.has_password) {
      document.getElementById("passwordHint").textContent = "كلمة مرور مخزنة. اترك الحقل فارغاً للإبقاء عليها.";
    }
  } catch (err) {
    showMsg("تعذر الاتصال بالخادم", true);
  }
});

document.getElementById("testBtn").addEventListener("click", () => {
  showMsg("اختبار الاتصال غير مُفعّل بعد (M13).", true);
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