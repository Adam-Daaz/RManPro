"use strict";

const z = require("zod");

// Must match the CHECK on refunds.reason_code in 07_payments_refunds.sql.
const REFUND_REASON_CODES = [
  "wrong_order",
  "quality",
  "customer_cancel",
  "duplicate",
  "correction",
  "other",
];

const refundCreateSchema = z.object({
  amount: z.number().positive("amount must be a positive number"),
  reason: z.string().trim().min(1, "reason is required"),
  // Why the money goes back: without it every refund is `other` and no pattern
  // can be reported on.
  reason_code: z.enum(REFUND_REASON_CODES).optional().default("other"),
  // How the money leaves: cash hits the open drawer, card/original go back
  // through the payment channel. Defaults to the original payment method.
  refund_method: z.enum(["cash", "card", "original"]).optional().default("original"),
  // Optional link to the captured payment being reversed. When present, the
  // DB trigger keeps that payment's refunded status in sync.
  payment_id: z.string().uuid("payment_id must be a UUID").optional(),
  approval_level: z
    .enum(["cashier", "manager", "admin"])
    .optional()
    .default("cashier"),
});

module.exports = { refundCreateSchema, REFUND_REASON_CODES };
