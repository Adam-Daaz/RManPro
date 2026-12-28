"use strict";

/**
 * Money is shown in the restaurant currency everywhere.
 * The currency comes from the restaurant settings; SAR stays the default.
 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function loadI18n(lang, currency) {
  const store = { "rman-lang": lang };
  if (currency) store["rman-currency"] = currency;
  const previousStorage = global.localStorage;
  global.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
    removeItem: (k) => {
      delete store[k];
    },
  };
  jest.resetModules();
  const i18n = require(path.join(ROOT, "frontend/js/i18n.js"));
  return { i18n, store, restore: () => (global.localStorage = previousStorage) };
}

describe("currency comes from the restaurant settings", () => {
  it("defaults to SAR when nothing is saved", () => {
    const { i18n, restore } = loadI18n("ar");
    try {
      expect(i18n.getCurrency()).toBe("SAR");
      expect(i18n.formatMoney(12.5)).toBe("12.50 ريال");
    } finally {
      restore();
    }
  });

  it("formats with the saved currency in Arabic and English", () => {
    const ar = loadI18n("ar", "AED");
    try {
      expect(ar.i18n.formatMoney(7)).toBe("7.00 AED");
    } finally {
      ar.restore();
    }
    const en = loadI18n("en", "USD");
    try {
      expect(en.i18n.getCurrency()).toBe("USD");
      expect(en.i18n.formatMoney(7)).toBe("7.00 USD");
    } finally {
      en.restore();
    }
  });

  it("setCurrency saves the code and fires one change event", () => {
    const { i18n, store, restore } = loadI18n("en", "SAR");
    try {
      const events = [];
      global.document = { dispatchEvent: (e) => events.push(e) };
      global.CustomEvent = class CustomEvent {
        constructor(type, init) {
          this.type = type;
          this.detail = init && init.detail;
        }
      };
      i18n.setCurrency("egp");
      expect(store["rman-currency"]).toBe("EGP");
      expect(events.length).toBe(1);
      expect(events[0].detail.currency).toBe("EGP");
      i18n.setCurrency("not-a-code");
      expect(i18n.getCurrency()).toBe("EGP");
    } finally {
      delete global.document;
      delete global.CustomEvent;
      restore();
    }
  });

  it("shifts show money with the currency label", () => {
    const shifts = read("frontend/js/shifts.js");
    expect(shifts).toContain("RManI18n.formatMoney");
  });

  it("A4 invoice money follows the invoice currency", () => {
    const escapeHtml = (v) =>
      String(v == null ? "" : v)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    const context = {
      window: { RManI18n: { currencyLabel: () => "SAR" }, location: { search: "" } },
      document: { readyState: "complete", addEventListener() {} },
      URLSearchParams,
      escapeHtml,
    };
    vm.createContext(context);
    vm.runInContext(read("frontend/js/print-a4.js"), context);
    const invoice = {
      invoice_number: "INV-1",
      currency: "AED",
      items: [{ name: "Tea", qty: 1, unit_price: 5, line_total: 5, line_tax_amount: 1 }],
      totals: { tax_exclusive: 5, tax_amount: 1, discount_total: 0, grand_total: 6 },
    };
    const html = context.buildA4Html(invoice, { printButton: false });
    expect(html).toContain("6.00 AED");
    expect(html).not.toContain("6.00 SAR");
    const noCurrency = context.buildA4Html({ ...invoice, currency: undefined }, { printButton: false });
    expect(noCurrency).toContain("6.00 SAR");
  });

  it("the invoice API carries the restaurant currency", () => {
    const invoices = read("backend/src/controllers/invoices.js");
    expect(invoices).toContain("r.currency AS currency");
    expect(invoices).toContain("currency: order.currency || \"SAR\"");
  });
});
