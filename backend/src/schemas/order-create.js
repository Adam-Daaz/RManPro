"use strict";

const z = require("zod");

const orderItemSchema = z.object({
  menu_item_id: z.string().trim().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u, "invalid menu_item_id format"),
  quantity: z.number().int().positive("quantity must be a positive integer"),
  unit_price: z.number().nonnegative("unit_price must be non-negative").default(0),
  modifiers: z.array(z.string().trim().uuid()).optional().default([]),
  split_id: z.string().trim().uuid().optional(),
});

const uuid = z.string().trim().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u);

const orderCreateSchema = z
  .object({
    order_type: z.enum(["dine_in", "takeaway", "delivery"]).optional(),
    // The till sends null for takeaway and delivery. A null table is the same
    // as no table, not invalid input.
    table_id: uuid.nullable().optional(),
    branch_id: uuid.optional(),
    delivery_address: z.string().trim().min(1).optional(),
    delivery_fee: z.number().nonnegative().optional(),
    customer_phone: z.string().trim().optional(),
    customer_id: uuid.optional(),
    notes: z.string().trim().optional(),
    idempotency_key: z.string().trim().optional(),
    items: z.array(orderItemSchema).min(1, "at least one item is required"),
  })
  .superRefine((data, ctx) => {
    const type = data.order_type || (data.table_id ? "dine_in" : "takeaway");
    if (type === "dine_in" && !data.table_id) {
      ctx.addIssue({ code: "custom", path: ["table_id"], message: "table_id is required for dine_in orders" });
    }
    if (type === "delivery" && !data.delivery_address) {
      ctx.addIssue({ code: "custom", path: ["delivery_address"], message: "delivery_address is required for delivery orders" });
    }
  });

module.exports = { orderCreateSchema };