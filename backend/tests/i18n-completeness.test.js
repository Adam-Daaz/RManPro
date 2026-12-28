"use strict";

/**
 * Translation completeness guard.
 *
 * i18n-keys checks the dictionary shape. This test checks the pages: Arabic
 * text that is written straight into the HTML (or an aria-label / placeholder)
 * never changes language, so it is a missing translation. Pages that still
 * have this debt are listed in KNOWN_DEBT with a reason; every other page must
 * be clean. Placeholders like {total} must match in all three languages.
 */

const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..", "..");
const FRONTEND = path.join(ROOT, "frontend");
const I18N = require(path.join(ROOT, "frontend", "js", "i18n.js"));
const { DICT } = I18N;
const LANGS = ["ar", "en", "ur"];
const ARABIC = /[\u0600-\u06FF]/;
const TRANSLATED_ATTRS = ["placeholder", "title", "aria-label", "alt"];

// Pages that still contain hard-coded Arabic strings. Keep this list short:
// each entry is debt, not an excuse for a new page.
const KNOWN_DEBT = {
  "materials.html": "87 hard-coded Arabic labels in the materials page",
  "recipes.html": "180 hard-coded Arabic labels in the recipes page",
  "ui-kit.html": "demo preview page with sample Arabic dish names",
};

function pageFiles() {
  return fs
    .readdirSync(FRONTEND)
    .filter((name) => name.endsWith(".html"))
    .sort();
}

function isCovered(element, attribute) {
  let node = element;
  while (node && node.tagName !== "BODY") {
    if (!attribute && (node.hasAttribute("data-i18n") || node.hasAttribute("data-i18n-html"))) {
      return true;
    }
    if (attribute && node.hasAttribute("data-i18n-attr")) {
      const spec = node.getAttribute("data-i18n-attr") || "";
      if (spec.split(",").some((pair) => pair.split(":")[0].trim() === attribute)) return true;
    }
    node = node.parentElement;
  }
  return false;
}

function untranslatedText(doc) {
  const bad = [];
  const walker = doc.createTreeWalker(doc.body, 4);
  let node = walker.nextNode();
  while (node) {
    const tag = node.parentElement ? node.parentElement.tagName : "";
    if (!["SCRIPT", "STYLE", "NOSCRIPT"].includes(tag)) {
      const text = String(node.nodeValue || "").trim();
      if (ARABIC.test(text) && !isCovered(node.parentElement, null)) {
        bad.push(`${tag}: ${text.slice(0, 40)}`);
      }
    }
    node = walker.nextNode();
  }
  return bad;
}

function untranslatedAttributes(doc) {
  const bad = [];
  doc.querySelectorAll("*").forEach((el) => {
    for (const attr of TRANSLATED_ATTRS) {
      const value = el.getAttribute(attr);
      if (!value || !ARABIC.test(value)) continue;
      if (!isCovered(el, attr)) bad.push(`${el.tagName.toLowerCase()}[${attr}]: ${value.slice(0, 40)}`);
    }
  });
  return bad;
}

describe("translation completeness", () => {
  it("has no hard-coded Arabic on pages outside the known-debt list", () => {
    const failures = [];
    for (const file of pageFiles()) {
      if (KNOWN_DEBT[file]) continue;
      const dom = new JSDOM(fs.readFileSync(path.join(FRONTEND, file), "utf8"));
      const doc = dom.window.document;
      for (const item of untranslatedText(doc)) failures.push(`${file} text ${item}`);
      for (const item of untranslatedAttributes(doc)) failures.push(`${file} attr ${item}`);
    }
    expect(failures).toEqual([]);
  });

  it("documents a reason for every known-debt page and keeps the list current", () => {
    const files = pageFiles();
    for (const [file, reason] of Object.entries(KNOWN_DEBT)) {
      expect(files).toContain(file);
      expect(reason.length).toBeGreaterThan(10);
      // A debt entry must still be real: when the page is fixed, remove the entry.
      const dom = new JSDOM(fs.readFileSync(path.join(FRONTEND, file), "utf8"));
      const doc = dom.window.document;
      const count = untranslatedText(doc).length + untranslatedAttributes(doc).length;
      expect(count).toBeGreaterThan(0);
    }
  });

  it("keeps the core pages clean: login, POS, KDS, orders, dashboard", () => {
    for (const file of ["login.html", "pos.html", "kds.html", "orders.html", "dashboard.html"]) {
      expect(KNOWN_DEBT[file]).toBeUndefined();
    }
  });

  it("uses the same {placeholders} in Arabic, English and Urdu", () => {
    const vars = (value) => {
      const out = new Set();
      for (const m of String(value).matchAll(/\{(\w+)\}/g)) out.add(m[1]);
      return Array.from(out).sort();
    };
    const mismatches = [];
    for (const key of Object.keys(DICT.ar)) {
      const expected = vars(DICT.ar[key]);
      for (const lang of LANGS) {
        const actual = vars(DICT[lang][key]);
        if (expected.join(",") !== actual.join(",")) {
          mismatches.push(`${key} (${lang}): [${actual.join(",")}] instead of [${expected.join(",")}]`);
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("does not leave a page attribute pointing at an empty translation", () => {
    const missing = [];
    for (const file of pageFiles()) {
      const dom = new JSDOM(fs.readFileSync(path.join(FRONTEND, file), "utf8"));
      const doc = dom.window.document;
      doc.querySelectorAll("[data-i18n]").forEach((el) => {
        const key = el.getAttribute("data-i18n");
        if (!key || !I18N.has(key)) missing.push(`${file}: ${key || "(empty)"}`);
      });
    }
    expect(missing).toEqual([]);
  });
});
