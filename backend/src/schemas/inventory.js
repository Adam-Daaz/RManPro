"use strict";

const z = require("zod");

// تطابق CHECK في الجدول
const UNITS = ["kg", "g", "l", "ml", "pcs"];
const ADJUST_TYPES = ["purchase", "waste", "adjustment", "count"];

const inventoryItemCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  sku: z.string().trim().max(60).optional(),
  unit: z.enum(UNITS),
  quantity: z.number().nonnegative().max(10_000_000).default(0),
  min_quantity: z.number().nonnegative().max(10_000_000).default(0),
  unit_cost: z.number().nonnegative().max(1_000_000).default(0),
  supplier: z.string().trim().max(120).optional(),
});

// purchase/waste: كمية موجبة | adjustment: تغيير بإشارة (غير صفري) | count: الكمية الفعلية بعد الجرد (>= 0)
const inventoryAdjustSchema = z.object({
  type: z.enum(ADJUST_TYPES),
  quantity: z.number().max(10_000_000),
  unit_cost: z.number().nonnegative().max(1_000_000).optional(),
  note: z.string().trim().max(300).optional(),
});

const bulkPurchaseSchema = z.object({
  items: z
    .array(
      z.object({
        inventory_item_id: z.guid(),
        quantity: z.number().positive().max(10_000_000),
        unit_cost: z.number().nonnegative().max(1_000_000).optional(),
      })
    )
    .min(1)
    .max(200),
  note: z.string().trim().max(300).optional(),
});

module.exports = { inventoryItemCreateSchema, inventoryAdjustSchema, bulkPurchaseSchema };
