"use strict";

const z = require("zod");

const modifierOptionCreateSchema = z.object({
  name: z.string().trim().min(1, "name is required"),
  price_delta: z.number().default(0),
  is_size: z.boolean().default(false),
  available: z.boolean().default(true),
});

module.exports = { modifierOptionCreateSchema };