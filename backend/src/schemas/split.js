"use strict";

const z = require("zod");
const { PAYMENT_METHODS } = require("./payment-create");

// تقسيم بالتساوي (parts) أو بمبالغ (amounts) أو بالبنود (groups) — واحد فقط
const splitCreateSchema = z
  .object({
    parts: z.number().int().min(2).max(20).optional(),
    amounts: z.array(z.number().positive()).min(2).max(20).optional(),
    groups: z
      .array(z.object({ label: z.string().trim().min(1).max(40).optional(), item_ids: z.array(z.guid()).min(1) }))
      .min(2)
      .max(20)
      .optional(),
  })
  .refine((b) => [b.parts, b.amounts, b.groups].filter(Boolean).length === 1, {
    message: "send exactly one of: parts, amounts, groups",
    path: ["parts"],
  });

const splitPaySchema = z.object({
  payment_method: z.enum(PAYMENT_METHODS, "invalid payment method"),
  tip_amount: z.number().nonnegative().max(100_000).optional().default(0),
});

const mergeSchema = z.object({ source_order_id: z.guid() });
const transferSchema = z.object({ table_id: z.guid() });

module.exports = { splitCreateSchema, splitPaySchema, mergeSchema, transferSchema };
