"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");

const storage = new AsyncLocalStorage();

function enterTenantContext(tenantId) {
  storage.enterWith(tenantId || null);
}

function getTenantId() {
  return storage.getStore() || null;
}

module.exports = { enterTenantContext, getTenantId };