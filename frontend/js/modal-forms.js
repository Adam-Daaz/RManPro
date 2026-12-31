"use strict";

document.addEventListener("click", function (e) {
  function closeModal(modal) {
    if (!modal) return;
    var form = modal.querySelector("form");
    if (form && window.RManForms && window.RManForms.isDirty(form)) {
      var message = "فيه تغييرات ما اتحفظتش. تقفل؟";
      try {
        if (typeof t === "function") message = t("form_unsaved") || message;
      } catch (err) {
        /* i18n is not loaded */
      }
      if (typeof window.confirm === "function" && !window.confirm(message)) return;
      delete form.dataset.rmanDirty;
    }
    modal.classList.add("hidden");
  }

  var o = e.target.closest && e.target.closest("[data-open-modal]");
  if (o) {
    var m = document.getElementById(o.getAttribute("data-open-modal"));
    if (m) {
      m.classList.remove("hidden");
      var first = m.querySelector(
        'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), select, textarea'
      );
      if (first && typeof first.focus === "function") {
        try {
          first.focus();
        } catch (err) {
          /* ignore */
        }
      }
    }
  }
  var c = e.target.closest && e.target.closest("[data-close-modal]");
  if (c) {
    var m2 = document.getElementById(c.getAttribute("data-close-modal"));
    closeModal(m2);
  }
  if (e.target.classList && e.target.classList.contains("modal")) {
    closeModal(e.target);
  }
});

document.addEventListener("keydown", function (e) {
  if (e.key === "Escape") {
    document.querySelectorAll(".modal:not(.hidden)").forEach(function (m) {
      m.classList.add("hidden");
    });
  }
});
