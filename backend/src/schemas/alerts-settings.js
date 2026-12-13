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
  overdue: z.boolean().optional(),
  overdue_minutes: z.coerce.number().int().min(5).max(180).optional(),
  daily_summary: z.boolean().optional(),
  shift_summary: z.boolean().optional(),
  summary_hour: z.coerce.number().int().min(0).max(23).optional(),
});

module.exports = { alertsSettingsSchema };
