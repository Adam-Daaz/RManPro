"use strict";

/**
 * The printed shift summary must be clean (one title, one label per figure,
 * no NaN) and must not show expected cash, counted cash or difference when the
 * server marks the shift as blind.
 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const I18N = require("../../frontend/js/i18n.js");

function loadBuilder() {
  const source = fs.readFileSync(path.join(__dirname, "..", "..", "frontend", "js", "shifts.js"), "utf8");
  const noop = () => {};
  const context = {
    window: {
      RManI18n: {
        t: I18N.t,
        formatMoney: (n) => Number(n).toFixed(2),
        paymentLabel: (m) => m,
      },
      setTimeout: noop,
      clearTimeout: noop,
    },
    document: { readyState: "loading", addEventListener: noop },
    localStorage: { getItem: () => null },
    fetch: () => {},
    location: { href: "" },
    setTimeout: noop,
    clearTimeout: noop,
    getLang: () => "ar",
    console,
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return context.buildShiftSummaryHtml;
}

const count = (html, text) => html.split(text).length - 1;

describe("shift summary printing", () => {
  const build = loadBuilder();
  const base = {
    shift: {
      id: "s1",
      staff_name: "Cashier",
      opened_at: "2026-12-28T08:00:00Z",
      closed_at: "2026-12-28T16:00:00Z",
      status: "closed",
      opening_cash: 500,
      counted_cash: 470,
      expected_cash: 480,
      difference: -10,
      difference_note: "miscount",
    },
    drawer: {
      opening_cash: 500,
      cash_sales: 0,
      cash_refunds: 0,
      paid_out: 20,
      cash_drops: 0,
      expected_cash: 480,
    },
    by_method: [{ method: "cash", amount: 0 }, { method: "card", amount: 120 }],
    refunds_total: 15,
    blind: false,
  };

  it("prints each figure once for a manager", () => {
    const html = build(base);
    expect(count(html, I18N.t("shift_summary_title"))).toBe(2); // <title> + <h1>
    expect(count(html, I18N.t("shift_refunds_total"))).toBe(1);
    expect(count(html, `<span>${I18N.t("shift_difference")}</span>`)).toBe(1);
    expect(html).toContain("480.00");
    expect(html).toContain("-10.00");
    expect(html).toContain("miscount");
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("undefined");
  });

  it("hides expected cash, counted cash, difference and the note on a blind count", () => {
    const blind = {
      ...base,
      blind: true,
      shift: { ...base.shift, expected_cash: null, difference: null, counted_cash: null },
      drawer: {
        opening_cash: 500,
        cash_sales: 0,
        cash_refunds: 0,
        paid_out: 20,
        cash_drops: 0,
      },
    };
    const html = build(blind);
    expect(html).not.toContain(I18N.t("shift_expected_cash"));
    expect(html).not.toContain(I18N.t("shift_cash_sales"));
    expect(html).not.toContain(I18N.t("shift_cash_refunds"));
    expect(html).not.toContain(I18N.t("shift_cash_drops"));
    expect(html).not.toContain(I18N.t("shift_counted_cash"));
    expect(html).not.toContain(`<span>${I18N.t("shift_difference")}</span>`);
    expect(html).not.toContain("miscount");
    expect(html).toContain(I18N.t("shift_opening_cash"));
    expect(html).toContain(I18N.t("shift_paid_out"));
    expect(html).toContain(I18N.t("shift_blind_hidden"));
    expect(html).not.toContain("NaN");
  });

  it("works for an open shift with no closed figures yet", () => {
    const open = {
      ...base,
      shift: { ...base.shift, status: "open", closed_at: null, counted_cash: null, difference: null, difference_note: null },
      by_method: [],
    };
    const html = build(open);
    expect(html).not.toContain(I18N.t("shift_by_method"));
    expect(html).not.toContain("NaN");
    expect(html).toContain("480.00");
  });
});
