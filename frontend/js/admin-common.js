"use strict";

// Shared helpers for the management screens (inventory, customers, audit,
// ZATCA, orders). Kept in one place so each page does not grow its own copy of
// token handling, error reporting and select filling.
(function () {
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

  // A 429 tells the user when to try again instead of showing "too many
  // requests" from the server. Retry-After is seconds; the draft-8 RateLimit
  // header carries reset=<seconds>.
  function retryAfterSeconds(res) {
    if (!res || !res.headers || !res.headers.get) return null;
    const retry = res.headers.get("retry-after");
    if (retry !== null && retry !== "" && Number.isFinite(Number(retry))) {
      return Math.max(0, Math.ceil(Number(retry)));
    }
    const draft = res.headers.get("ratelimit");
    if (draft) {
      const match = draft.match(/reset=(\d+)/);
      if (match) return Number(match[1]);
    }
    return null;
  }

  function rateLimitError(res) {
    const seconds = retryAfterSeconds(res);
    if (seconds !== null && seconds > 0) return t("rate_limited_wait", { seconds });
    return t("rate_limited_try_later");
  }

  // Common API error codes get a message in the page language. A code with no
  // translation keeps the server message, so nothing turns empty.
  const ERROR_KEY_PREFIX = "api_err_";
  function apiErrorMessage(code, serverMessage) {
    if (code && window.RManI18n && typeof window.RManI18n.has === "function") {
      const key = ERROR_KEY_PREFIX + code;
      if (window.RManI18n.has(key)) return t(key);
    }
    return serverMessage || t("api_err_request_error");
  }

  async function api(method, path, body) {
    let res;
    try {
      res = await fetch(path, {
        method,
        headers: authHeaders(body !== undefined ? { "Content-Type": "application/json" } : {}),
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      return { ok: false, error: err.message };
    }
    if (handleUnauthorized(res)) return { ok: false, unauthorized: true };
    if (res.status === 429) {
      return { ok: false, error: rateLimitError(res), code: "rate_limited", rateLimited: true };
    }
    if (res.status === 204) return { ok: res.ok, data: {} };
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = data.error && data.error.code;
      const serverMessage = (data.error && data.error.message) || data.message || `HTTP ${res.status}`;
      return {
        ok: false,
        error: apiErrorMessage(code, serverMessage),
        code,
      };
    }
    return { ok: true, data };
  }

  function showMsg(id, text, isError) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.className = `alert show ${isError ? "alert-error" : "alert-success"}`;
    clearTimeout(showMsg.timer);
    showMsg.timer = setTimeout(() => {
      el.className = "alert";
    }, 4000);
  }

  function money(value) {
    return Number(value || 0).toFixed(2);
  }

  function formatMoney(value) {
    if (window.RManI18n && typeof window.RManI18n.formatMoney === "function") {
      return window.RManI18n.formatMoney(value);
    }
    return money(value);
  }

  // Rebuild a <select> from [{value,label}] while keeping a valid selection.
  function fillSelect(select, choices, { placeholder, selected } = {}) {
    if (!select) return;
    const current = selected !== undefined ? selected : select.value;
    const opts = [];
    if (placeholder) opts.push(`<option value="">${escapeHtml(placeholder)}</option>`);
    for (const choice of choices || []) {
      opts.push(
        `<option value="${escapeHtml(choice.value)}"${String(choice.value) === String(current) ? " selected" : ""}>${escapeHtml(choice.label)}</option>`
      );
    }
    select.innerHTML = opts.join("");
  }

  function text(nodeId, value) {
    const el = document.getElementById(nodeId);
    if (el) el.textContent = value == null ? "" : String(value);
  }

  window.AdminUI = {
    authHeaders,
    handleUnauthorized,
    currentUser,
    api,
    rateLimitError,
    apiErrorMessage,
    showMsg,
    money,
    formatMoney,
    fillSelect,
    text,
  };
})();
