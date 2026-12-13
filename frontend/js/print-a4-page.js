"use strict";

// Wiring for the A4 print control page. It lives in a file, not an inline
// <script>, because the app's CSP only allows same-origin scripts.
//
// The invoice is drawn inside this page and printed from here. No new window
// is opened, so a popup blocker cannot leave the page blank.

function showMessage(text) {
  if (window.showA4Message && window.showA4Message(text)) return;
  window.alert(text);
}

function loadInvoice(id) {
  if (window.clearA4Message) window.clearA4Message();
  if (!id) {
    showMessage(window.RManI18n.t("print_a4_order_required"));
    return;
  }
  if (!window.fetchInvoice || !window.renderA4Preview) {
    showMessage(window.RManI18n.t("print_a4_fetch_failed"));
    return;
  }

  window
    .fetchInvoice(id)
    .then(function (invoice) {
      if (!invoice || !window.renderA4Preview(invoice)) {
        showMessage(window.RManI18n.t("print_a4_fetch_failed"));
        return;
      }
      window.printA4Preview();
    })
    .catch(function () {
      showMessage(window.RManI18n.t("print_a4_fetch_failed"));
    });
}

function init() {
  const btn = document.getElementById("printBtn");
  if (!btn) return;

  btn.addEventListener("click", function () {
    const id = (document.getElementById("orderId").value || "").trim();
    loadInvoice(id);
  });

  const printBtn = document.getElementById("printPreviewBtn");
  if (printBtn) {
    printBtn.addEventListener("click", function () {
      window.printA4Preview();
    });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
