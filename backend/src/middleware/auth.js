"use strict";

// Use default JWT_SECRET if not set (for Coolify/Docker Compose deployments)
const defaultJwtSecret = "rman-dev-jwt-secret-change-in-production";
const jwtSecret = process.env.JWT_SECRET || defaultJwtSecret;

const jwt = require("jsonwebtoken");

/**
 * Verify JWT token from Authorization header.
 * Attaches req.user and req.restaurant_id if valid.
 * Returns 401 if missing/invalid.
 */
function authenticateToken(req, res, next) {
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
  jwt.verify(
    token,
    jwtSecret,
    { ignoreExpiration: false },
    (err, payload) => {
      if (err) {
        // token expired or invalid
        return res.status(401).json({
          error: {
            code: "unauthenticated",
            message: err.message,
          },
        });
      }

      //payload: { sub: userId, role, restaurant_id, iat, exp }
      req.user = payload;
      req.restaurant_id = payload.restaurant_id;
      next();
    }
  );
}

/**
 * Optional authentication: sets req.user if token present, otherwise undefined.
 * Useful for routes that work both authenticated and guest.
 */
function optionalAuth(req, res, next) {
  const authHeader = req.headers["authorization"];
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    req.user = undefined;
    return next();
  }

  const token = authHeader.split(" ")[1];
  jwt.verify(token, jwtSecret, (err, payload) => {
    if (err) {
      req.user = undefined;
    } else {
      req.user = payload;
      req.restaurant_id = payload.restaurant_id;
    }
    next();
  });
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

/**
 * Restaurant ownership guard: only allow requests for the restaurant owned by this user.
 * Checks req.user.restaurant_id against the restaurant_id in the request (e.g. URL param).
 */
function restaurantOwnership(req, res, next) {
  // allow if req.user.role === 'admin' (admin owns all restaurants)
  if (req.user.role === "admin") return next();

  // otherwise, the restaurant_id must match (from URL param or body)
  const requestRestaurantId =
    req.params.restaurant_id || req.body.restaurant_id;
  if (!requestRestaurantId || requestRestaurantId !== req.user.restaurant_id) {
    return res.status(403).json({
      error: {
        code: "forbidden",
        message: "restaurant access denied: you do not own this restaurant",
      },
    });
  }
  next();
}

module.exports = {
  authenticateToken,
  optionalAuth,
  authorizeRoles,
  restaurantOwnership,
};