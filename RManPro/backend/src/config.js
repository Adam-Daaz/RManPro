"use strict";

/**
 * إعداد مركزي: في الإنتاج لا توجد قيم افتراضية للأسرار — غيابها يوقف التشغيل برسالة واضحة
 * بدل أن يعمل الخادم بسرّ معروف يسمح بتزوير التوكنات.
 */
const isProduction = process.env.NODE_ENV === "production";

function required(name, devFallback) {
  const value = process.env[name];
  if (value) return value;
  if (isProduction) {
    throw new Error(`${name} is required in production (set it in Coolify → Environment Variables)`);
  }
  return devFallback;
}

module.exports = {
  isProduction,
  jwtSecret: required("JWT_SECRET", "rman-dev-only-secret-do-not-use-in-production"),
  databaseUrl: required(
    "DATABASE_URL",
    "postgres://restaurant_user:local_dev_password@127.0.0.1:5432/restaurant"
  ),
};
