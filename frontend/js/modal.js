"use strict";

// Shared modal dialog. Replaces the "details appear at the bottom of the page"
// pattern with a centered, scrollable overlay that closes on ESC, backdrop
// click or the close button. Any page can open it with RManModal.open().
(function () {
  function ensure() {
    if (document.getElementById("rmanModalBackdrop")) return;
    const backdrop = document.createElement("div");
    backdrop.id = "rmanModalBackdrop";
    backdrop.className = "rman-modal-backdrop";
    backdrop.addEventListener("click", close);

    const dialog = document.createElement("div");
    dialog.id = "rmanModal";
    dialog.className = "rman-modal";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.innerHTML =
      '<div class="rman-modal-head">' +
      '  <h2 id="rmanModalTitle" class="rman-modal-title"></h2>' +
      '  <button type="button" class="rman-modal-close" aria-label="' + (typeof t === 'function' ? t('form_close') : 'Close') + '">×</button>' +
      "</div>" +
      '<div class="rman-modal-body" id="rmanModalBody"></div>';

    document.body.appendChild(backdrop);
    document.body.appendChild(dialog);
    dialog.querySelector(".rman-modal-close").addEventListener("click", close);
  }

  function open(options) {
    options = options || {};
    ensure();
    const title = document.getElementById("rmanModalTitle");
    const body = document.getElementById("rmanModalBody");
    if (title) title.textContent = options.title ? String(options.title) : "";
    if (body) {
      body.innerHTML = "";
      if (options.body instanceof Node) {
        body.appendChild(options.body);
      } else if (options.body != null) {
        body.innerHTML = String(options.body);
      }
    }
    const backdrop = document.getElementById("rmanModalBackdrop");
    const dialog = document.getElementById("rmanModal");
    if (backdrop) backdrop.classList.add("open");
    if (dialog) dialog.classList.add("open");
    document.body.style.overflow = "hidden";
    if (window.RManForms && window.RManForms.enhance && body) window.RManForms.enhance(body);
    const first = dialog && dialog.querySelector(
      'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), select, textarea'
    );
    if (first && typeof first.focus === "function") {
      try {
        first.focus();
      } catch (err) {
        /* ignore */
      }
    }
    window.RManModal._onClose = typeof options.onClose === "function" ? options.onClose : null;
    window.RManModal._lastFocus = document.activeElement;
  }

  function close() {
    const backdrop = document.getElementById("rmanModalBackdrop");
    const dialog = document.getElementById("rmanModal");
    if (backdrop) backdrop.classList.remove("open");
    if (dialog) dialog.classList.remove("open");
    document.body.style.overflow = "";
    const cb = window.RManModal._onClose;
    window.RManModal._onClose = null;
    if (cb) {
      try {
        cb();
      } catch (err) {
        /* ignore */
      }
    }
    if (window.RManModal._lastFocus && typeof window.RManModal._lastFocus.focus === "function") {
      try {
        window.RManModal._lastFocus.focus();
      } catch (err) {
        /* ignore */
      }
    }
  }

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") close();
  });

  window.RManModal = { open: open, close: close, _onClose: null, _lastFocus: null };
})();
