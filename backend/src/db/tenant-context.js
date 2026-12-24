"use strict";

/**
 * Tenant context for the current request or job (Stage D — Phase 12).
 *
 * The pool reads the tenant from this store when it checks out a connection and
 * sets `app.restaurant_id` on that connection. The value comes only from a
 * verified token or from the tenant resolver of a public route, never from a
 * body, query or header.
 */
const { AsyncLocalStorage } = require("node:async_hooks");

const storage = new AsyncLocalStorage();

/**
 * Run `fn` with the given restaurant id as the current tenant.
 * @param {string|null|undefined} restaurantId
 * @param {Function} fn
 */
function runWithTenant(restaurantId, fn) {
  return storage.run({ restaurantId: restaurantId || null }, fn);
}

/**
 * Current tenant id, or null when no request context is active.
 * @returns {string|null}
 */
function getTenantId() {
  const store = storage.getStore();
  return store && store.restaurantId ? store.restaurantId : null;
}

module.exports = { runWithTenant, getTenantId };
