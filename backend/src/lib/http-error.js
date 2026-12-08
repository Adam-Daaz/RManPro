"use strict";

const errorTracker = require("./error-tracker");

/**
 * One failure path for controllers.
 *
 * Every controller used to answer `res.status(500).json({ error: { code:
 * "internal_error", message: err.message } })`, which sends SQL text,
 * constraint names and table structure to any signed-in user. Here the real
 * error is logged and recorded for /api/monitoring, and the client gets a
 * generic message.
 *
 * `status` lets a handler keep a meaningful non-500 code (for example 409);
 * only the message is sanitised.
 */
function handleError(res, err, req, status) {
  const code = Number(status || (err && (err.status || err.statusCode))) || 500;
  errorTracker.record(err, req);
  if (req && typeof req.log === "object" && req.log !== null) {
    req.log.error({ err }, "request failed");
  } else {
    console.error("request failed:", (err && err.message) || err);
  }
  res.status(code).json({
    error: {
      code: code >= 500 ? "internal_error" : "request_error",
      message: code >= 500 ? "internal server error" : String((err && err.message) || "request failed"),
    },
  });
}

module.exports = { handleError };
