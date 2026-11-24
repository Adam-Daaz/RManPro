"use strict";

const z = require("zod");

const orderItemSchema = z.object({
  menu_item_id: z.guid("invalid menu_item_id format"),
  quantity: z.number().int("quantity must be an integer").positive("quantity must be positive").max(999),
  // السعر يأتي من السيرفر دائمًا. unit_price يُقبل فقط مع client_uuid (طلب أوفلاين) ويُعلَّم الطلب price_mismatch إن اختلف.
  unit_price: z.number().nonnegative().optional(),
  modifiers: z.array(z.guid()).max(30).optional().default([]),
  split_id: z.guid().optional(),
  notes: z.string().trim().max(500).optional(),
});

const orderCreateSchema = z
  .object({
    order_type: z.enum(["dine_in", "takeaway"]).default("dine_in"),
    table_id: z.guid("invalid table_id format").optional(),
    customer_phone: z.string().trim().min(5).max(20).optional(),
    customer_id: z.guid().optional(),
    notes: z.string().trim().max(500).optional(),
    client_uuid: z.guid().optional(),
    items: z.array(orderItemSchema).min(1, "at least one item is required").max(100),
  })
  .refine((o) => o.order_type !== "dine_in" || o.table_id, {
    message: "table_id is required for dine_in orders",
    path: ["table_id"],
  });

module.exports = { orderCreateSchema };
