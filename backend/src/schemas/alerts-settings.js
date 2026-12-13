"use strict";

const z = require("zod");

const email = z
  .string()
  .trim()
  .max(320)
  .refine(
    (value) => value === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
    "email must be an address"
  );

const alertsSettingsSchema = z.object({
  email: email.optional(),
  enabled: z.boolean().optional(),
  low_stock: z.boolean().optional(),
});

module.exports = { alertsSettingsSchema };
