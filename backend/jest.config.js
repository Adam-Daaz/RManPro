"use strict";

module.exports = {
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/**/*.test.js"],
  setupFiles: ["<rootDir>/tests/setup-env.js"],
  globalSetup: "<rootDir>/tests/global-setup.js",
  testTimeout: 30000,
};