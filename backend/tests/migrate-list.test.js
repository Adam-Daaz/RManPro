"use strict";

const fs = require("fs");
const path = require("path");

describe("migrate.sh", () => {
  it("lists every migration file", () => {
    const dbDir = path.join(__dirname, "..", "..", "database");
    const files = fs.readdirSync(dbDir).filter((f) => f.endsWith(".sql"));
    const script = fs.readFileSync(path.join(dbDir, "migrate.sh"), "utf8");
    const missing = files.filter((f) => !script.includes(f));
    expect(missing).toEqual([]);
  });
});
