"use strict";

const z = require("zod");

// القيم تطابق CHECK في جدول refunds
const REASON_CODES = ["wrong_order", "quality", "customer_cancel", "duplicate", "correction", "other"];

const refundCreateSchema = z
  .object({
    amount: z.number().positive("amount must be a positive number").max(1_000_000),
    reason_code: z.enum(REASON_CODES, "invalid reason_code"),
    notes: z.string().trim().max(500).optional(),
    refund_method: z.enum(["cash", "card", "original"]).default("original"),
    payment_id: z.guid().optional(),
    restock: z.boolean().default(false),
    reference: z.string().trim().max(100).optional(), // مرجع عملية البطاقة من الطرفية
  })
  .refine((r) => r.reason_code !== "other" || r.notes, {
    message: 'notes are required when reason_code is "other"',
    path: ["notes"],
  });

const refundDecisionSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
});

module.exports = { refundCreateSchema, refundDecisionSchema, REASON_CODES };
