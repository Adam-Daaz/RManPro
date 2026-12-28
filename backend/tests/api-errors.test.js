"use strict";

/**
 * API error codes are shown in the page language.
 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const I18N = require("../../frontend/js/i18n.js");

function loadAdminUI(lang, fetchImpl) {
  const source = fs.readFileSync(path.join(__dirname, "..", "..", "frontend", "js", "admin-common.js"), "utf8");
  const noop = () => {};
  const context = {
    window: {
      RManI18n: {
        has: (key) => I18N.has(key),
        t: (key, vars) => I18N.t(key, vars),
      },
      t: (key, vars) => I18N.DICT[lang][key] || I18N.t(key, vars),
      location: { href: "" },
    },
    document: { getElementById: () => null },
    localStorage: { getItem: () => null, removeItem: noop },
    atob: () => "{}",
    fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({}) })),
    t: (key, vars) => I18N.DICT[lang][key] || I18N.t(key, vars),
    escapeHtml: (v) => String(v == null ? "" : v),
    clearTimeout: noop,
    setTimeout: noop,
    console,
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return context.window.AdminUI;
}

describe("API error translation", () => {
  it("has a translation for every mapped error code in all three languages", () => {
    const codes = [
      "validation_error", "not_found", "conflict", "forbidden", "unauthorized",
      "unauthenticated", "rate_limited", "internal_error", "request_error",
      "insufficient_drawer", "payout_requires_approval",
      "difference_note_required", "checklist_incomplete", "invalid_state",
    ];
    for (const code of codes) {
      for (const lang of ["ar", "en", "ur"]) {
        expect(typeof I18N.DICT[lang]["api_err_" + code]).toBe("string");
      }
    }
  });

  it("returns the page-language message for a known code", () => {
    expect(loadAdminUI("ar").apiErrorMessage("not_found", "shift not found")).toBe(
      I18N.DICT.ar.api_err_not_found
    );
    expect(loadAdminUI("en").apiErrorMessage("not_found", "shift not found")).toBe(
      I18N.DICT.en.api_err_not_found
    );
  });

  it("keeps the server message for an unknown code", () => {
    expect(loadAdminUI("en").apiErrorMessage("some_new_code", "server detail")).toBe("server detail");
    expect(loadAdminUI("en").apiErrorMessage("some_new_code", "")).toBe(I18N.DICT.en.api_err_request_error);
  });

  it("translates the error returned by api()", async () => {
    const ui = loadAdminUI("ar", async () => ({
      ok: false,
      status: 404,
      headers: { get: () => null },
      json: async () => ({ error: { code: "not_found", message: "shift not found" } }),
    }));
    const res = await ui.api("GET", "/api/shifts/x/summary");
    expect(res.ok).toBe(false);
    expect(res.code).toBe("not_found");
    expect(res.error).toBe(I18N.DICT.ar.api_err_not_found);
  });
});
