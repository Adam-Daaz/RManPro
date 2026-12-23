"use strict";

// Minimal Jest config used only for `tests/tenant-audit.test.js`.
// No globalSetup: the audit test is a pure static scan and never needs the
// database. Local and full-suite runs still use jest.config.js, which has
// globalSetup and truncates test tables.

const path = require("path");

module.exports = {
  rootDir: path.join(__dirname),
  testEnvironment: "node",
  testTimeout: 30000,
  testMatch: ["**/tenant-audit.test.js"],
};
