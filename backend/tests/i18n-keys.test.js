"use strict";

/**
 * Guards the bilingual dictionary behind `frontend/js/i18n.js`.
 *
 * Arabic is the source language and English is layered on top, so a key that
 * only exists on one side renders the other language's text (or the raw key)
 * to half the customers. Keys referenced from the markup drift the same way:
 * a renamed `data-i18n` key fails silently because `t()` falls back to the key.
 */

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const I18N = require(path.join(ROOT, "frontend", "js", "i18n.js"));

const { DICT, has } = I18N;
const LANGS = ["ar", "en", "ur"];

function htmlFiles() {
  return fs
    .readdirSync(path.join(ROOT, "frontend"))
    .filter((name) => name.endsWith(".html"))
    .map((name) => `frontend/${name}`);
}

function jsFiles() {
  return fs
    .readdirSync(path.join(ROOT, "frontend", "js"))
    .filter((name) => name.endsWith(".js") && name !== "i18n.js")
    .map((name) => `frontend/js/${name}`);
}

// Literal keys passed to a translation call: t("key") and L("key"). Dynamic
// keys (t("status_" + x)) are resolved through helpers and are not checked.
function referencedJsKeys(source) {
  const keys = [];
  for (const m of source.matchAll(/\b(?:t|L)\(\s*["']([A-Za-z0-9_]+)["']/g)) keys.push(m[1]);
  return keys;
}

// data-i18n="key" plus the key side of data-i18n-attr="attr:key,attr2:key2".
function referencedKeys(source) {
  const keys = [];
  for (const m of source.matchAll(/data-i18n="([^"]+)"/g)) keys.push(m[1].trim());
  for (const m of source.matchAll(/data-i18n-attr="([^"]+)"/g)) {
    for (const pair of m[1].split(",")) {
      const parts = pair.split(":");
      if (parts.length === 2 && parts[1].trim()) keys.push(parts[1].trim());
    }
  }
  return keys;
}

describe("i18n dictionary", () => {
  it("defines both languages", () => {
    expect(Object.keys(DICT).sort()).toEqual(LANGS);
  });

  it("uses the same keys in every language", () => {
    const ar = Object.keys(DICT.ar).sort();
    const en = Object.keys(DICT.en).sort();
    const ur = Object.keys(DICT.ur).sort();
    expect({ missingFromEn: ar.filter((k) => !(k in DICT.en)) }).toEqual({ missingFromEn: [] });
    expect({ missingFromAr: en.filter((k) => !(k in DICT.ar)) }).toEqual({ missingFromAr: [] });
    expect({ missingFromUr: ar.filter((k) => !(k in DICT.ur)) }).toEqual({ missingFromUr: [] });
    expect({ missingFromAr2: ur.filter((k) => !(k in DICT.ar)) }).toEqual({ missingFromAr2: [] });
  });

  it("has a non-empty string for every key", () => {
    for (const lang of LANGS) {
      const empty = Object.keys(DICT[lang]).filter(
        (k) => typeof DICT[lang][k] !== "string" || DICT[lang][k].trim() === ""
      );
      expect({ lang, empty }).toEqual({ lang, empty: [] });
    }
  });

  it("resolves every data-i18n key used in the pages", () => {
    const files = htmlFiles();
    expect(files).toEqual(expect.arrayContaining(["frontend/pos.html", "frontend/self-order.html"]));

    const missing = [];
    for (const file of files) {
      const keys = referencedKeys(fs.readFileSync(path.join(ROOT, file), "utf8"));
      for (const key of keys) if (!has(key)) missing.push(`${file}: ${key}`);
    }
    expect(missing).toEqual([]);
  });

  it("resolves every literal key passed to t()/L() in the scripts", () => {
    const files = jsFiles();
    expect(files).toEqual(expect.arrayContaining(["frontend/js/kds.js", "frontend/js/pos.js"]));

    const missing = [];
    for (const file of files) {
      const keys = referencedJsKeys(fs.readFileSync(path.join(ROOT, file), "utf8"));
      for (const key of keys) if (!has(key)) missing.push(`${file}: ${key}`);
    }
    expect(missing).toEqual([]);
  });
});
