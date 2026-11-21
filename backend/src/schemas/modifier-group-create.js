"use strict";

const z = require("zod");

const modifierGroupCreateSchema = z.object({
  name: z.string().trim().min(1, "name is required"),
  min_options: z.number().int().nonnegative("min_options must be a non-negative integer").default(0),
  max_options: z.number().int().positive("max_options must be a positive integer").min(1).default(1),
  mandatory: z.boolean().default(false),
});

module.exports = { modifierGroupCreateSchema };