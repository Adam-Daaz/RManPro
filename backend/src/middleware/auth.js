"use strict";

const jwt = require("jsonwebtoken");
const { jwtSecret } = require("../config");
const { enterTenantContext } = require("../lib/tenant-log-context");
const { runWithTenant } = require("../db/tenant-context");
const { isTenantArchived, tenantArchived } = require("../services/tenant-status");

/**
 * Verify JWT token from Authorization header.
 * Attaches req.user and req.restaurant_id if valid.
 * Returns 401 if missing/invalid.
 */
async function authenticateToken(req, res, next) {
  const authHeader = req.headers["authorization"];
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      error: {
        code: "unauthenticated",
        message: "missing or malformed Bearer token",
      },
    });
  }

  const token = authHeader.split(" ")[1];
  let payload;
  try {
    payload = jwt.verify(token, jwtSecret, { ignoreExpiration: false });
  } catch (err) {
    // token expired or invalid
    return res.status(401).json({
      error: {
        code: "unauthenticated",
        message: "invalid or expired token",
      },
    });
  }

  // Only staff tokens act on a tenant. A platform operator token has no
  // restaurant_id and must go through the platform guard instead.
  if (!payload.restaurant_id || payload.role === "platform_operator") {
    return res.status(401).json({
      error: { code: "unauthenticated", message: "invalid or expired token" },
    });
  }

  // A live token stops working as soon as its restaurant is archived.
  if (await isTenantArchived(payload.restaurant_id)) {
    return tenantArchived(res);
  }

  //payload: { sub: userId, role, restaurant_id, iat, exp }
  req.user = payload;
  req.restaurant_id = payload.restaurant_id;
  enterTenantContext(payload.restaurant_id);
  if (req.log && typeof req.log.child === "function") {
    req.log = req.log.child({ tenant_id: payload.restaurant_id });
  }
  // The tenant comes from the verified token only. Every query in this
  // request runs with app.restaurant_id set to this value.
  runWithTenant(payload.restaurant_id, next);
}

/**
 * Role-based guard: only allow specified roles.
 * @param {...string} allowedRoles - one or more role names
 */
function authorizeRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !req.user.role) {
      return res.status(403).json({
        error: {
          code: "forbidden",
          message: "role required",
        },
      });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: {
          code: "forbidden",
          message: `role "${req.user.role}" not allowed`,
        },
      });
    }
    next();
  };
}

module.exports = {
  authenticateToken,
  authorizeRoles,
};