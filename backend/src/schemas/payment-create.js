"use strict";

const z = require("zod");

const paymentCreateSchema = z.object({
  amount: z
    .number()
    .positive("amount must be a positive number")
    .transform((val) => Number(val)),
  payment_method: z
    .string()
    .trim()
    .min(1, "payment_method is required")
    .regex(/^(cash|card|transfer|mobile|credit)$/, "invalid payment method"),
  idempotency_key: z.string().trim().optional().default(undefined),
});

module.exports = { paymentCreateSchema };