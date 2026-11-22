"use strict";

const z = require("zod");

const modifierOptionCreateSchema = z.object({
  name: z.string().trim().min(1, "name is required"),
  price_delta: z.number().default(0),
  is_size: z.boolean().default(false),
  is_available: z.boolean().default(true),
  sort_order: z.number().int().default(0).optional(),
});

module.exports = { modifierOptionCreateSchema };