"use strict";

const z = require("zod");

const refundCreateSchema = z.object({
  amount: z
    .number()
    .positive("amount must be a positive number")
    .transform((val) => Number(val)),
  reason: z.string().trim().min(1, "reason is required"),
  approval_level: z
    .enum(["cashier", "manager", "admin"])
    .optional()
    .default("cashier"),
});

module.exports = { refundCreateSchema };