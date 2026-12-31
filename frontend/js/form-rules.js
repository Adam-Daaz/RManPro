"use strict";

// Shared form rules for the admin and operations screens.
// - Add/edit forms open in a side panel (full screen on a phone).
// - Enter saves, Esc closes; the first field takes focus.
// - Number fields ask for a decimal/numeric keyboard and accept Arabic digits.
// - A validation error shows under its own field, and typed values stay.
// - The save button locks while the request is in flight.
(function () {
  if (window.RManForms) return;

  function tr(key, fallback) {
    try {
      if (typeof t === "function") {
        const value = t(key);
        if (value && value !== key) return value;
      }
    } catch (err) {
      /* i18n is not loaded on this page */
    }
    return fallback || key;
  }

  const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
  const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
  function normalizeDigits(value) {
    return String(value)
      .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
      .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
      .replace(/[٫،]/g, ".");
  }

  const busyForms = new Set();
  let pending = 0;
  let unlockTimer = null;

  function fieldOf(input) {
    if (!input) return null;
    if (input.closest) return input.closest(".field") || input.parentElement;
    return input.parentElement;
  }

  function errorNode(input) {
    const field = fieldOf(input);
    if (!field) return null;
    for (const child of Array.from(field.children)) {
      if (child.classList && child.classList.contains("field-error")) return child;
    }
    const node = document.createElement("span");
    node.className = "field-error";
    node.setAttribute("role", "alert");
    node.hidden = true;
    field.appendChild(node);
    return node;
  }

  function showFieldError(input, message) {
    if (!input) return;
    const node = errorNode(input);
    if (!node) return;
    node.textContent = message || tr("form_invalid", "قيمة غير صحيحة");
    node.hidden = false;
    input.setAttribute("aria-invalid", "true");
  }

  function clearFieldError(input) {
    if (!input) return;
    const field = fieldOf(input);
    if (field) {
      for (const child of Array.from(field.children)) {
        if (child.classList && child.classList.contains("field-error")) {
          child.textContent = "";
          child.hidden = true;
        }
      }
    }
    input.removeAttribute("aria-invalid");
  }

  function clearFormErrors(form) {
    if (!form || !form.querySelectorAll) return;
    form.querySelectorAll(".field-error").forEach((node) => {
      node.textContent = "";
      node.hidden = true;
    });
    form.querySelectorAll("[aria-invalid]").forEach((node) => node.removeAttribute("aria-invalid"));
  }

  function validityMessage(input) {
    const validity = input.validity || {};
    if (validity.valueMissing) return tr("form_required", "هذا الحقل مطلوب");
    if (validity.typeMismatch) return tr("form_invalid", "قيمة غير صحيحة");
    if (validity.rangeUnderflow || validity.rangeOverflow || validity.stepMismatch) {
      return tr("form_invalid", "قيمة غير صحيحة");
    }
    return tr("form_invalid", "قيمة غير صحيحة");
  }

  function markDirty(form) {
    if (form) form.dataset.rmanDirty = "1";
  }

  function isDirty(form) {
    return Boolean(form && form.dataset.rmanDirty === "1");
  }

  function enhanceInput(input) {
    if (!input || input.dataset.rmanReady === "1") return;
    input.dataset.rmanReady = "1";
    const type = String(input.getAttribute("type") || "text").toLowerCase();
    const name = String(input.getAttribute("name") || input.id || "");
    if (!input.hasAttribute("inputmode")) {
      if (type === "number") {
        const step = String(input.getAttribute("step") || "");
        const integer = step === "1" || /qty|count|party|points|limit|sort|minutes|tables/i.test(name);
        input.setAttribute("inputmode", integer ? "numeric" : "decimal");
      } else if (type === "tel" || /phone|mobile|tel/i.test(name)) {
        input.setAttribute("inputmode", "tel");
      }
    }
    input.addEventListener("invalid", (event) => {
      event.preventDefault();
      showFieldError(input, validityMessage(input));
    });
    input.addEventListener("beforeinput", (event) => {
      if (type !== "number" || !event.data || !/[٠-٩۰-۹٫،]/.test(event.data)) return;
      event.preventDefault();
      const start = typeof input.selectionStart === "number" ? input.selectionStart : input.value.length;
      const end = typeof input.selectionEnd === "number" ? input.selectionEnd : start;
      const next = (input.value.slice(0, start) + normalizeDigits(event.data) + input.value.slice(end)).replace(/[^0-9.]/g, "");
      input.value = next;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    input.addEventListener("input", () => {
      if (type === "number") {
        const fixed = normalizeDigits(input.value);
        if (fixed !== input.value) input.value = fixed;
      }
      clearFieldError(input);
      if (input.form) markDirty(input.form);
    });
    input.addEventListener("change", () => {
      if (input.form) markDirty(input.form);
    });
  }

  function enhance(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll("input").forEach(enhanceInput);
    root.querySelectorAll("form").forEach((form) => {
      if (form.dataset.rmanFormReady === "1") return;
      form.dataset.rmanFormReady = "1";
      form.addEventListener("reset", () => {
        delete form.dataset.rmanDirty;
        clearFormErrors(form);
        setTimeout(() => {
          const panel = form._rmanPanel;
          if (panel) closePanel(panel, true);
        }, 0);
      });
    });
  }

  function submitButton(form) {
    return form.querySelector('button[type="submit"], button:not([type])');
  }

  function lockForm(form) {
    busyForms.add(form);
    form.setAttribute("aria-busy", "true");
    const button = submitButton(form);
    if (button) {
      button.dataset.rmanWasDisabled = button.disabled ? "1" : "";
      button.disabled = true;
    }
  }

  function unlockForm(form) {
    busyForms.delete(form);
    form.removeAttribute("aria-busy");
    const button = submitButton(form);
    if (button) {
      const wasDisabled = button.dataset.rmanWasDisabled === "1";
      button.disabled = wasDisabled;
      delete button.dataset.rmanWasDisabled;
    }
  }

  function unlockAll() {
    busyForms.forEach(unlockForm);
  }

  function scheduleUnlock() {
    clearTimeout(unlockTimer);
    unlockTimer = setTimeout(() => {
      if (pending === 0) unlockAll();
    }, 120);
  }

  function patchFetch() {
    if (window.__rmanFetchPatched || typeof window.fetch !== "function") return;
    // A test mock (jest.fn) keeps its own call log; do not wrap it.
    if (window.fetch.mock) return;
    const nativeFetch = window.fetch;
    window.fetch = function () {
      pending += 1;
      let result;
      try {
        result = nativeFetch.apply(this, arguments);
      } catch (err) {
        pending = Math.max(0, pending - 1);
        scheduleUnlock();
        throw err;
      }
      Promise.resolve(result).then(
        () => {
          pending = Math.max(0, pending - 1);
          scheduleUnlock();
        },
        () => {
          pending = Math.max(0, pending - 1);
          scheduleUnlock();
        }
      );
      return result;
    };
    window.__rmanFetchPatched = true;
  }

  const panels = [];

  function openPanel(panel) {
    if (!panel) return;
    panel.hidden = false;
    panel.classList.add("open");
    if (panel._backdrop) panel._backdrop.classList.add("open");
    document.body.style.overflow = "hidden";
    if (panel._trigger) panel._trigger.setAttribute("aria-expanded", "true");
    const first = panel.querySelector(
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

  function closePanel(panel, force) {
    if (!panel || panel.hidden) return;
    const form = panel._form;
    if (!force && isDirty(form)) {
      const ok = typeof window.confirm === "function" ? window.confirm(tr("form_unsaved", "فيه تغييرات ما اتحفظتش. تقفل؟")) : true;
      if (!ok) return;
      delete form.dataset.rmanDirty;
    }
    panel.hidden = true;
    panel.classList.remove("open");
    if (panel._backdrop) panel._backdrop.classList.remove("open");
    if (!panels.some((p) => p !== panel && !p.hidden)) document.body.style.overflow = "";
    if (panel._trigger) {
      panel._trigger.setAttribute("aria-expanded", "false");
      try {
        panel._trigger.focus();
      } catch (err) {
        /* ignore */
      }
    }
  }

  function setupPanel(form) {
    if (!form || form.dataset.rmanPanel === "1") return;
    form.dataset.rmanPanel = "1";
    const titleKey = form.getAttribute("data-panel-title-key");
    let title = titleKey ? tr(titleKey, "") : "";
    if (!title) {
      const button = submitButton(form);
      if (button) title = String(button.textContent || "").trim();
    }
    if (!title) title = tr("form_add", "إضافة");

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "btn btn-secondary form-panel-trigger";
    trigger.textContent = title;
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-expanded", "false");

    const backdrop = document.createElement("div");
    backdrop.className = "form-panel-backdrop";

    const panel = document.createElement("aside");
    panel.className = "form-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", title);
    panel.hidden = true;

    const head = document.createElement("div");
    head.className = "form-panel-head";
    const heading = document.createElement("h2");
    heading.textContent = title;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "form-panel-close";
    close.setAttribute("aria-label", tr("form_close", "إغلاق"));
    close.textContent = "×";
    head.appendChild(heading);
    head.appendChild(close);

    const body = document.createElement("div");
    body.className = "form-panel-body";
    const wrap = document.createElement("div");
    wrap.className = "section";
    wrap.appendChild(form);
    body.appendChild(wrap);

    panel.appendChild(head);
    panel.appendChild(body);
    panel._form = form;
    panel._trigger = trigger;
    panel._backdrop = backdrop;
    form._rmanPanel = panel;
    trigger._rmanPanel = panel;

    if (form.parentNode) form.parentNode.insertBefore(trigger, form);
    document.body.appendChild(backdrop);
    document.body.appendChild(panel);
    panels.push(panel);

    trigger.addEventListener("click", () => openPanel(panel));
    close.addEventListener("click", () => closePanel(panel));
    backdrop.addEventListener("click", () => closePanel(panel));
  }

  // Submit lock + duplicate guard.
  document.addEventListener(
    "submit",
    (event) => {
      const form = event.target;
      if (!form || form.tagName !== "FORM") return;
      if (busyForms.has(form)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      clearFormErrors(form);
      lockForm(form);
      markDirty(form);
      if (pending === 0) {
        clearTimeout(unlockTimer);
        unlockTimer = setTimeout(() => {
          if (pending === 0) unlockAll();
        }, 0);
      }
    },
    true
  );

  // Enter saves.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    const target = event.target;
    if (!target || target.tagName !== "INPUT") return;
    const type = String(target.getAttribute("type") || "text").toLowerCase();
    if (["checkbox", "radio", "button", "submit", "reset", "file"].includes(type)) return;
    const form = target.form || (target.closest ? target.closest("form") : null);
    if (!form) return;
    if (busyForms.has(form)) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    if (typeof form.reportValidity === "function" && !form.reportValidity()) return;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

  // Esc closes the open side panel or modal.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const open = panels.find((panel) => !panel.hidden);
    if (open) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closePanel(open);
      return;
    }
    const modals = Array.from(document.querySelectorAll(".modal:not(.hidden)"));
    if (modals.length === 0) return;
    const modal = modals[modals.length - 1];
    const form = modal.querySelector("form");
    if (form && isDirty(form)) {
      const ok = typeof window.confirm === "function" ? window.confirm(tr("form_unsaved", "فيه تغييرات ما اتحفظتش. تقفل؟")) : true;
      if (!ok) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      delete form.dataset.rmanDirty;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    modal.classList.add("hidden");
  });

  function boot() {
    patchFetch();
    enhance(document);
    document.querySelectorAll("form[data-panel-form]").forEach(setupPanel);
  }

  window.RManForms = {
    enhance,
    showFieldError,
    clearFieldError,
    clearFormErrors,
    openPanel,
    closePanel,
    isDirty,
    _normalizeDigits: normalizeDigits,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }

  if (window.RManI18n && typeof window.RManI18n.onChange === "function") {
    window.RManI18n.onChange(() => enhance(document));
  }
})();
