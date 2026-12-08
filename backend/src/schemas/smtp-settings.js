"use strict";

const z = require("zod");

// The settings page sends an empty port as null; anything else is coerced, so a
// non-numeric value is rejected instead of being stored as NaN.
const optionalPort = z.preprocess(
  (value) =>
    value === null || value === undefined || value === "" ? undefined : Number(value),
  z
    // Zod 4 reads `error`; `invalid_type_error` was silently ignored here.
    .number({ error: "port must be a number" })
    .int("port must be an integer")
    .min(1, "port must be between 1 and 65535")
    .max(65535, "port must be between 1 and 65535")
    .optional()
);

// An empty `from` clears the field; a non-empty one must look like an address.
const optionalEmail = z
  .string()
  .trim()
  .max(320)
  .refine(
    (value) => value === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
    "from must be an email address"
  )
  .optional();

const smtpSettingsSchema = z.object({
  host: z.string().trim().max(255).optional(),
  port: optionalPort,
  secure: z.boolean().optional(),
  user: z.string().trim().max(255).optional(),
  password: z.string().max(1024).optional(),
  from: optionalEmail,
  enabled: z.boolean().optional(),
});

module.exports = { smtpSettingsSchema };
