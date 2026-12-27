"use strict";

// Reports cut days in the Riyadh day. Pin the process timezone before any test
// worker starts so Date matches the database session timezone set in setup-env.js.
process.env.TZ = "Asia/Riyadh";

module.exports = {
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/**/*.test.js"],
  setupFiles: ["<rootDir>/tests/setup-env.js"],
  setupFilesAfterEnv: ["<rootDir>/tests/setup-after-env.js"],
  // Run the tests with `npm test`, never a bare `jest`: the PDF tests load
  // pdfkit, which needs fontkit, and fontkit is an ES module. Node can require
  // one, but only when the run has --experimental-vm-modules, and the test
  // script sets that flag. Without it the PDF tests fail to load module code.
  globalSetup: "<rootDir>/tests/global-setup.js",
  testTimeout: 30000,
  // Every suite talks to the one seeded database: the same restaurant, the same
  // admin, the same cash drawer. Run in parallel, a suite that opens a shift,
  // edits the menu or enrols MFA changes the rows a neighbour is using, and
  // both fail at random. One worker at a time keeps the run repeatable.
  maxWorkers: 1,
};
