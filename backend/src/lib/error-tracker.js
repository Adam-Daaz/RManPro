"use strict";

// Lightweight in-process error tracking for the monitoring endpoint.
// A ring buffer keeps the last N errors without growing memory or needing a
// table; it resets on restart, which is acceptable for an operational view.
//
// Entries are scoped by restaurant_id: the monitoring endpoint only ever
// returns the caller's own errors, so a SQL/stack message from another tenant
// can never leak through a shared process buffer.

const errorLog = require("./error-log");

const MAX_ERRORS = 50;
const errors = [];
// Writes still on their way to the database, so a reader can wait for them.
const pending = new Set();

function record(err, req) {
  const entry = {
    at: new Date().toISOString(),
    restaurant_id: (req && req.restaurant_id) || null,
    method: req && req.method ? req.method : null,
    path: req && req.originalUrl ? req.originalUrl : (req && req.url ? req.url : null),
    status: Number((err && (err.status || err.statusCode)) || 500),
    message: String((err && err.message) || err),
  };
  errors.push(entry);
  if (errors.length > MAX_ERRORS) errors.shift();

  // The ring buffer resets on restart; this copy survives it.
  const write = errorLog
    .insert(entry)
    .catch((err) => {
      console.error("error log write failed:", (err && err.message) || err);
    })
    .finally(() => pending.delete(write));
  pending.add(write);
  return entry;
}

/** Wait for pending database writes (used before an overview read). */
async function flush() {
  if (pending.size === 0) return;
  await Promise.all([...pending]);
}

// When restaurantId is supplied only that tenant's entries are returned.
// Omitting it is reserved for internal/test use, never for an HTTP response.
function recent(limit, restaurantId) {
  const scoped = restaurantId
    ? errors.filter((e) => e.restaurant_id === restaurantId)
    : errors;
  const n = Number.isFinite(limit) && limit > 0 ? Math.min(limit, scoped.length) : scoped.length;
  return scoped.slice(-n);
}

function count(restaurantId) {
  if (!restaurantId) return errors.length;
  return errors.reduce((n, e) => n + (e.restaurant_id === restaurantId ? 1 : 0), 0);
}

function clear() {
  errors.length = 0;
}

module.exports = { record, recent, count, clear, flush, MAX_ERRORS };
