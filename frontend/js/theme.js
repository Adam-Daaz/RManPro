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

  // Solid SVG icons keep the switch readable in both themes; the thin ☾/☀
  // glyphs washed out on the light surface.
  const SUN_ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
    '<circle cx="12" cy="12" r="4.2" fill="currentColor"/>' +
    '<path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6" ' +
    'stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  const MOON_ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
    '<path d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a.75.75 0 0 0-1-.9 9.9 9.9 0 1 0 13 13 .75.75 0 0 0-.9-1Z" fill="currentColor"/></svg>';

  function paint() {
    const dark = isDark();
    const t = window.RManI18n && typeof window.RManI18n.t === "function" ? window.RManI18n.t : null;
    const label = t ? t(dark ? "theme_day" : "theme_night") : dark ? "الوضع النهاري" : "الوضع الليلي";
    document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
      button.innerHTML = dark ? SUN_ICON : MOON_ICON;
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
