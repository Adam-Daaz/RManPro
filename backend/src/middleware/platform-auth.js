"use strict";

const jwt = require("jsonwebtoken");
const { jwtSecret } = require("../config");
const { systemPool } = require("../db/system-pool");

const SETUP_ROLE = "platform_operator_setup";

function bearerToken(req) {
  const authHeader = req.headers["authorization"];
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  return authHeader.split(" ")[1];
}

async function verifyOperator(req, res, next, expectedRole) {
  const token = bearerToken(req);
  if (!token) {
    return res.status(401).json({
      error: { code: "unauthenticated", message: "missing or malformed Bearer token" },
    });
  }

  let payload;
  try {
    payload = jwt.verify(token, jwtSecret, { ignoreExpiration: false });
  } catch (err) {
    return res.status(401).json({
      error: { code: "unauthenticated", message: "invalid or expired token" },
    });
  }

  if (payload.role !== expectedRole) {
    return res.status(403).json({
      error: { code: "forbidden", message: "platform operator role required" },
    });
  }

  const result = await systemPool.query(
    "SELECT id, name, phone, is_active, mfa_enabled FROM platform_operators WHERE id = $1",
    [payload.sub]
  );
  const operator = result.rows[0];
  if (!operator || !operator.is_active) {
    return res.status(401).json({
      error: { code: "unauthenticated", message: "invalid or expired token" },
    });
  }
  // Access tokens are only issued after MFA enrollment. Re-check the row so a
  // cleared MFA flag also stops an already issued token.
  if (expectedRole === "platform_operator" && !operator.mfa_enabled) {
    return res.status(401).json({
      error: { code: "unauthenticated", message: "mfa is required for platform operators" },
    });
  }

  req.platformOperator = operator;
  return next();
}

/**
 * Guard for /api/platform/* and the platform-only tenant export.
 *
 * A platform token carries role "platform_operator" and no restaurant_id.
 * A valid restaurant token gets 403: it is signed in, but not allowed here.
 * The operator row is re-read on every call so deactivating it stops access.
 */
function authenticatePlatformOperator(req, res, next) {
  return verifyOperator(req, res, next, "platform_operator");
}

/**
 * Short-lived token issued by /api/platform/login before MFA enrollment is
 * complete. It only reaches the MFA enroll/verify endpoints, never the tenant
 * administration routes.
 */
function authenticatePlatformSetup(req, res, next) {
  return verifyOperator(req, res, next, SETUP_ROLE);
}

module.exports = { authenticatePlatformOperator, authenticatePlatformSetup, SETUP_ROLE };
