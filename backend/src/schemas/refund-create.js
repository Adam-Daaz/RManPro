"use strict";

const z = require("zod");

const refundCreateSchema = z.object({
  amount: z.number().positive("amount must be a positive number"),
  reason: z.string().trim().min(1, "reason is required"),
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

module.exports = { refundCreateSchema };
