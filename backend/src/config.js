"use strict";

/**
 * Single source of environment configuration.
 *
 * Four modules used to fall back to a well-known development JWT secret and a
 * hard-coded dev database URL. In production that means a missing variable
 * silently signs tokens anyone can forge, or points the API at a database that
 * does not exist. Here the production process refuses to start instead, and
 * every caller reads the same value.
 *
 * Only DATABASE_URL and JWT_SECRET are required. JWT_REFRESH_SECRET is
 * optional: without it, refresh tokens fall back to JWT_SECRET (with a
 * warning), so a deployment that sets the two required values always boots.
 */

const packageJson = require("../package.json");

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

// A separate refresh secret is stronger, but it must not stop a deployment:
// the compose stack only hands the app JWT_SECRET. When JWT_REFRESH_SECRET is
// absent, refresh tokens use the access secret and the boot log says so.
const refreshOverride = process.env.JWT_REFRESH_SECRET;
const jwtRefreshSecret =
  typeof refreshOverride === "string" && refreshOverride.trim() !== ""
    ? refreshOverride
    : jwtSecret;

if (isProduction && jwtRefreshSecret === jwtSecret) {
  console.warn(
    "JWT_REFRESH_SECRET is not set: refresh tokens use JWT_SECRET. " +
      "Set JWT_REFRESH_SECRET to a different value to isolate the two token families."
  );
}

// The API runs as the least-privilege role rman_app (migration 93). Keep the
// owner URL (DATABASE_URL) for migrations and fixtures; replace the user and
// password with rman_app and RMAN_APP_PASSWORD for the app pool.
function buildAppDatabaseUrl(databaseUrl) {
  const envPassword = process.env.RMAN_APP_PASSWORD;
  const hasEnvPassword = typeof envPassword === "string" && envPassword.trim() !== "";
  const url = new URL(databaseUrl);
  if (url.username === "rman_app" && !hasEnvPassword) return databaseUrl;
  if (hasEnvPassword) {
    url.username = "rman_app";
    url.password = envPassword;
    return url.toString();
  }
  if (isProduction) {
    throw new Error("RMAN_APP_PASSWORD is required when NODE_ENV=production");
  }
  url.username = "rman_app";
  url.password = "local_dev_password";
  return url.toString();
}

const databaseUrl = read("DATABASE_URL", DEV_DATABASE_URL);

const config = {
  isProduction,
  // One source for the app version: backend/package.json. The frontend reads
  // it from /api/version and the API docs use it too.
  version: packageJson.version,
  demoMode: process.env.DEMO_MODE === "true",
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || "0.0.0.0",
  databaseUrl,
  appDatabaseUrl: buildAppDatabaseUrl(databaseUrl),
  jwtSecret,
  jwtRefreshSecret,
  pgPoolMax: Number(process.env.PG_POOL_MAX || 10),
  // Restaurant reporting timezone. Used to convert UTC timestamps to local dates.
  reportTimeZone: (process.env.REPORT_TIME_ZONE && process.env.REPORT_TIME_ZONE.trim() !== "")
    ? process.env.REPORT_TIME_ZONE.trim()
    : "Asia/Riyadh",
};

module.exports = config;
