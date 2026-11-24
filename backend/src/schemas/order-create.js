"use strict";

const z = require("zod");

const orderItemSchema = z.object({
  menu_item_id: z.string().trim().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u, "invalid menu_item_id format"),
  quantity: z.number().int().positive("quantity must be a positive integer"),
  unit_price: z.number().nonnegative("unit_price must be non-negative").default(0),
  modifiers: z.array(z.string().trim().uuid()).optional().default([]),
  split_id: z.string().trim().uuid().optional(),
});

const orderCreateSchema = z.object({
  table_id: z.string().trim().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u, "invalid table_id format"),
  customer_phone: z.string().trim().optional(),
  customer_id: z.string().trim().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u).optional(),
  notes: z.string().trim().optional(),
  idempotency_key: z.string().trim().optional(),
  items: z.array(orderItemSchema).min(1, "at least one item is required"),
});

module.exports = { orderCreateSchema };