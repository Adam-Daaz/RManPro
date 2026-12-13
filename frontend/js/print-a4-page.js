"use strict";

// Wiring for the A4 print control page. It lives in a file, not an inline
// <script>, because the app's CSP only allows same-origin scripts.

function showMessage(text) {
  if (window.showA4Message && window.showA4Message(text)) return;
  window.alert(text);
}

function init() {
  const btn = document.getElementById("printBtn");
  if (!btn) return;

  btn.addEventListener("click", function () {
    if (window.clearA4Message) window.clearA4Message();
    const id = (document.getElementById("orderId").value || "").trim();
    if (!id) {
      showMessage(window.RManI18n.t("print_a4_order_required"));
      return;
    }
    if (!window.fetchInvoice) {
      showMessage(window.RManI18n.t("print_a4_fetch_failed"));
      return;
    }

    // Open the print window now, inside the click, so popup blockers do not
    // eat it; fill it in once the invoice has been issued/fetched.
    const win = window.open("", "_blank");
    if (!win) {
      showMessage(window.RManI18n.t("print_a4_popup_blocked"));
      return;
    }
    window
      .fetchInvoice(id)
      .then(function (invoice) {
        if (!invoice || !window.writeA4Document) {
          win.close();
          showMessage(window.RManI18n.t("print_a4_fetch_failed"));
          return;
        }
        window.writeA4Document(win, invoice);
      })
      .catch(function () {
        win.close();
        showMessage(window.RManI18n.t("print_a4_fetch_failed"));
      });
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
