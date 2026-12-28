"use strict";

/*
 * One theme for every screen.
 * - Dark is the default.
 * - The choice is kept per device in localStorage ("rman-theme").
 * - This file runs in <head> before the page paints, so the screen never
 *   flashes the wrong theme.
 * - Any element with [data-theme-toggle] becomes a switch button.
 */
(function () {
  const KEY = "rman-theme";
  const root = document.documentElement;
  const stored = localStorage.getItem(KEY);
  root.dataset.theme = stored === "light" ? "light" : "dark";

  function isDark() {
    return root.dataset.theme !== "light";
  }

  function paint() {
    const dark = isDark();
    const t = window.RManI18n && typeof window.RManI18n.t === "function" ? window.RManI18n.t : null;
    const label = t ? t(dark ? "theme_day" : "theme_night") : dark ? "الوضع النهاري" : "الوضع الليلي";
    document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
      button.textContent = dark ? "☀" : "☾";
      button.setAttribute("aria-pressed", String(dark));
      button.setAttribute("aria-label", label);
      button.title = label;
    });
  }

  // The server copy follows the user to another device. A failed save is not
  // worth a message: the local choice still applies on this device.
  function saveRemote(theme) {
    const token = localStorage.getItem("access_token");
    if (!token) return;
    fetch("/api/auth/theme", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ theme }),
    }).catch(() => {});
  }

  function toggle() {
    root.dataset.theme = isDark() ? "light" : "dark";
    localStorage.setItem(KEY, root.dataset.theme);
    paint();
    saveRemote(root.dataset.theme);
  }

  // Safe to call more than once: a button is wired only once.
  function wire() {
    document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
      if (button.dataset.themeWired) return;
      button.dataset.themeWired = "1";
      button.addEventListener("click", toggle);
    });
    paint();
  }

  window.RManTheme = { toggle, wire, paint, isDark };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", wire);
  } else {
    wire();
  }
})();
