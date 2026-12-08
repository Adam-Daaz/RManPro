"use strict";

/**
 * ج2 — guard the browser/agent scripts.
 *
 * Frontend code is not covered by ESLint (which runs in `backend/`), and a
 * committed stray line in `frontend/js/kds.js` once broke the whole kitchen
 * screen while every check stayed green. Parsing each script here makes that
 * class of outage fail `npm test` (and CI) instead of the shift.
 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");

function jsFiles(dir) {
  return fs
    .readdirSync(path.join(ROOT, dir))
    .filter((name) => name.endsWith(".js"))
    .map((name) => `${dir}/${name}`);
}

const FILES = [...jsFiles("frontend/js"), ...jsFiles("print-agent")];

const PAGE_FILES = fs
  .readdirSync(path.join(ROOT, "frontend"))
  .filter((name) => name.endsWith(".html"))
  .map((name) => `frontend/${name}`);

// backend/src/app.js sets scriptSrc: ["'self'"], so a browser refuses to run
// inline <script> blocks and on*="" handlers. They fail silently (a console
// error only), which is how the KDS station filter sat broken while every API
// test passed. Catch them at build time instead.
function cspViolations(source, { html }) {
  const problems = [];
  if (html && /<script\b(?![^>]*\bsrc=)[^>]*>/i.test(source)) {
    problems.push("inline <script>");
  }
  if (/\bon(?:click|change|submit|input|load|error|keydown|keyup)\s*=\s*\\?["']/i.test(source)) {
    problems.push("inline event handler");
  }
  return problems;
}

describe("browser and print-agent scripts parse", () => {
  it("finds the scripts it is supposed to guard", () => {
    expect(FILES).toEqual(
      expect.arrayContaining([
        "frontend/js/pos.js",
        "frontend/js/kds.js",
        "frontend/js/offline-queue.js",
        "print-agent/worker.js",
      ])
    );
  });

  it.each(FILES)("%s", (relativePath) => {
    const source = fs.readFileSync(path.join(ROOT, relativePath), "utf8");
    expect(() => new vm.Script(source, { filename: relativePath })).not.toThrow();
  });

  it("ships the nav script that five pages import", () => {
    expect(fs.existsSync(path.join(ROOT, "frontend/js/nav.js"))).toBe(true);
  });

  it("has no script the content-security policy would block", () => {
    const offenders = [];
    for (const file of PAGE_FILES) {
      const problems = cspViolations(fs.readFileSync(path.join(ROOT, file), "utf8"), { html: true });
      if (problems.length) offenders.push(`${file}: ${problems.join(", ")}`);
    }
    for (const file of jsFiles("frontend/js")) {
      const problems = cspViolations(fs.readFileSync(path.join(ROOT, file), "utf8"), { html: false });
      if (problems.length) offenders.push(`${file}: ${problems.join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });
});
