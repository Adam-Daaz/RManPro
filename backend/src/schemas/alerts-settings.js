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
  // Manager alerts (Atlas 7): one email per kind, not again inside the cooldown.
  cooldown_minutes: z.coerce.number().int().min(5).max(1440).optional(),
  service_request: z.boolean().optional(),
  service_request_minutes: z.coerce.number().int().min(1).max(120).optional(),
  cash_short: z.boolean().optional(),
  cash_short_amount: z.coerce.number().min(0).optional(),
  cash_short_pct: z.coerce.number().min(0).max(1000).optional(),
  margin: z.boolean().optional(),
  telegram_chat_id: z.string().trim().max(128).optional(),
  telegram_bot_token: z.string().trim().max(256).optional(),
});

module.exports = { alertsSettingsSchema };
