"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const FRONTEND = path.join(ROOT, "frontend");

function htmlFiles() {
  return fs
    .readdirSync(FRONTEND)
    .filter((name) => name.endsWith(".html"))
    .map((name) => path.join(FRONTEND, name));
}

describe("accessibility baseline", () => {
  it("every HTML page declares lang, dir, and a non-empty title", () => {
    for (const file of htmlFiles()) {
      const html = fs.readFileSync(file, "utf8");
      expect(html).toMatch(/<html[^>]*\slang="[a-z-]+"/i);
      expect(html).toMatch(/<html[^>]*\sdir="(ltr|rtl)"/i);
      expect(html).toMatch(/<title[^>]*>[^<]+<\/title>/i);
    }
  });

  it("images in page templates have alt text", () => {
    for (const file of htmlFiles()) {
      const html = fs.readFileSync(file, "utf8");
      const imgs = html.match(/<img\b[^>]*>/gi) || [];
      for (const img of imgs) {
        expect(img).toMatch(/\salt="/i);
      }
    }
  });
});