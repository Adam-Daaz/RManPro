"use strict";

module.exports = {
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/**/*.test.js"],
  setupFiles: ["<rootDir>/tests/setup-env.js"],
  globalSetup: "<rootDir>/tests/global-setup.js",
  testTimeout: 30000,
  // Every suite talks to the one seeded database: the same restaurant, the same
  // admin, the same cash drawer. Run in parallel, a suite that opens a shift,
  // edits the menu or enrols MFA changes the rows a neighbour is using, and
  // both fail at random. One worker at a time keeps the run repeatable.
  maxWorkers: 1,
};
