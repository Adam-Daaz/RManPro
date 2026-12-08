"use strict";

/**
 * Single source of environment configuration.
 *
 * Four modules used to fall back to a well-known development JWT secret and a
 * hard-coded dev database URL. In production that means a missing variable
 * silently signs tokens anyone can forge, or points the API at a database that
 * does not exist. Here the production process refuses to start instead, and
 * every caller reads the same value.
 */

const isProduction = process.env.NODE_ENV === "production";

const DEV_DATABASE_URL = "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant";
const DEV_JWT_SECRET = "rman-dev-jwt-secret-change-in-production";

function read(name, devFallback) {
  const value = process.env[name];
  if (typeof value === "string" && value.trim() !== "") return value;
  if (isProduction) {
    throw new Error(`${name} is required when NODE_ENV=production`);
  }
  return devFallback;
}

const jwtSecret = read("JWT_SECRET", DEV_JWT_SECRET);

const config = {
  isProduction,
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || "0.0.0.0",
  databaseUrl: read("DATABASE_URL", DEV_DATABASE_URL),
  jwtSecret,
  // Refresh tokens must not be signed with the access-token secret: a leaked
  // access secret would then also mint long-lived refresh tokens.
  jwtRefreshSecret: read("JWT_REFRESH_SECRET", jwtSecret),
  pgPoolMax: Number(process.env.PG_POOL_MAX || 10),
};

module.exports = config;
