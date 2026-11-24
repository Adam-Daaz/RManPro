"use strict";

const z = require("zod");

// القيم تطابق CHECK في جدول payments.method
const PAYMENT_METHODS = ["cash", "card", "transfer", "wallet", "online"];

const paymentCreateSchema = z.object({
  amount: z.number().positive("amount must be a positive number").max(1_000_000),
  tip_amount: z.number().nonnegative().max(100_000).optional().default(0),
  payment_method: z.enum(PAYMENT_METHODS, "invalid payment method"),
  idempotency_key: z.string().trim().min(8).max(100).optional(),
});

module.exports = { paymentCreateSchema, PAYMENT_METHODS };
