"use strict";

const jwt = require("jsonwebtoken");
const { jwtSecret } = require("../config");
const { systemPool } = require("../db/system-pool");

/**
 * Guard for /api/platform/* and the platform-only tenant export.
 *
 * A platform token carries role "platform_operator" and no restaurant_id.
 * A valid restaurant token gets 403: it is signed in, but not allowed here.
 * The operator row is re-read on every call so deactivating it stops access.
 */
async function authenticatePlatformOperator(req, res, next) {
  const authHeader = req.headers["authorization"];
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      error: { code: "unauthenticated", message: "missing or malformed Bearer token" },
    });
  }

  const token = authHeader.split(" ")[1];
  let payload;
  try {
    payload = jwt.verify(token, jwtSecret, { ignoreExpiration: false });
  } catch (err) {
    return res.status(401).json({
      error: { code: "unauthenticated", message: "invalid or expired token" },
    });
  }

  if (payload.role !== "platform_operator") {
    return res.status(403).json({
      error: { code: "forbidden", message: "platform operator role required" },
    });
  }

  const result = await systemPool.query(
    "SELECT id, name, phone, is_active FROM platform_operators WHERE id = $1",
    [payload.sub]
  );
  const operator = result.rows[0];
  if (!operator || !operator.is_active) {
    return res.status(401).json({
      error: { code: "unauthenticated", message: "invalid or expired token" },
    });
  }

  req.platformOperator = operator;
  return next();
}

module.exports = { authenticatePlatformOperator };
