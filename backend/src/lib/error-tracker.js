"use strict";

// Lightweight in-process error tracking for the monitoring endpoint.
// A ring buffer keeps the last N errors without growing memory or needing a
// table; it resets on restart, which is acceptable for an operational view.

const MAX_ERRORS = 50;
const errors = [];

function record(err, req) {
  const entry = {
    at: new Date().toISOString(),
    method: req && req.method ? req.method : null,
    path: req && req.originalUrl ? req.originalUrl : (req && req.url ? req.url : null),
    status: Number((err && (err.status || err.statusCode)) || 500),
    message: String((err && err.message) || err),
  };
  errors.push(entry);
  if (errors.length > MAX_ERRORS) errors.shift();
  return entry;
}

function recent(limit) {
  const n = Number.isFinite(limit) && limit > 0 ? Math.min(limit, errors.length) : errors.length;
  return errors.slice(-n);
}

function count() {
  return errors.length;
}

function clear() {
  errors.length = 0;
}

module.exports = { record, recent, count, clear, MAX_ERRORS };