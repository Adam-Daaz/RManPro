"use strict";

const z = require("zod");

const discountBase = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,30}$/, "code must be 3-30 chars: letters, digits, _ or -"),
  name: z.string().trim().min(1).max(120),
  type: z.enum(["percent", "fixed"]),
  value: z.number().positive().max(1_000_000),
  scope: z.enum(["order", "item", "category"]).default("order"),
  applies_to: z.guid().nullable().optional(), // معرّف الصنف أو الفئة حسب النطاق
  min_order_total: z.number().nonnegative().default(0),
  max_discount: z.number().positive().nullable().optional(),
  starts_at: z.coerce.date().nullable().optional(),
  ends_at: z.coerce.date().nullable().optional(),
  usage_limit: z.number().int().positive().nullable().optional(),
  per_customer_limit: z.number().int().positive().nullable().optional(),
  requires_approval_over: z.number().nonnegative().nullable().optional(),
  is_active: z.boolean().default(true),
});

const discountCreateSchema = discountBase
  .refine((d) => d.type !== "percent" || d.value <= 100, { message: "percent value must be <= 100", path: ["value"] })
  .refine((d) => d.scope === "order" || d.applies_to, { message: "applies_to is required for item/category scope", path: ["applies_to"] })
  .refine((d) => !d.starts_at || !d.ends_at || d.ends_at > d.starts_at, { message: "ends_at must be after starts_at", path: ["ends_at"] });

const discountUpdateSchema = discountBase.partial().omit({ code: true });

// تطبيق خصم على طلب: برمز، أو يدوي (type + value + reason)
const orderDiscountSchema = z
  .object({
    code: z.string().trim().toUpperCase().optional(),
    type: z.enum(["percent", "fixed"]).optional(),
    value: z.number().positive().max(1_000_000).optional(),
    reason: z.string().trim().min(3).max(300).optional(),
    order_item_id: z.guid().optional(),
    approver_phone: z.string().trim().max(20).optional(),
    approver_secret: z.string().max(100).optional(),
  })
  .refine((b) => b.code || (b.type && b.value && b.reason), {
    message: "send a discount code, or type + value + reason for a manual discount",
    path: ["code"],
  })
  .refine((b) => !(b.code && (b.type || b.value)), { message: "send either code or a manual discount, not both", path: ["code"] })
  .refine((b) => b.type !== "percent" || b.value <= 100, { message: "percent value must be <= 100", path: ["value"] });

module.exports = { discountCreateSchema, discountUpdateSchema, orderDiscountSchema };
