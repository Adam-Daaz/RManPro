"use strict";

const z = require("zod");

const modifierGroupCreateSchema = z.object({
  name: z.string().trim().min(1, "name is required"),
  selection_type: z.enum(["single", "multi"]).default("single"),
  min_select: z.number().int().nonnegative("min_select must be a non-negative integer").default(0),
  max_select: z.number().int().positive("max_select must be a positive integer").nullable().optional(),
  required: z.boolean().default(false),
  sort_order: z.number().int().default(0).optional(),
});

module.exports = { modifierGroupCreateSchema };