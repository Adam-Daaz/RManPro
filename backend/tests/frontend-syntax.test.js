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

const FILES = [...jsFiles("frontend/js"), "frontend/sw.js", ...jsFiles("print-agent")];

describe("browser and print-agent scripts parse", () => {
  it("finds the scripts it is supposed to guard", () => {
    expect(FILES).toEqual(
      expect.arrayContaining([
        "frontend/js/pos.js",
        "frontend/js/kds.js",
        "frontend/js/offline-queue.js",
        "frontend/sw.js",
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
});
