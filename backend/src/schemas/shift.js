"use strict";

const z = require("zod");

const shiftOpenSchema = z.object({
  opening_cash: z.number().nonnegative("opening_cash must be >= 0").max(1_000_000).default(0),
});

const shiftCloseSchema = z.object({
  counted_cash: z.number().nonnegative("counted_cash must be >= 0").max(10_000_000),
  notes: z.string().trim().max(500).optional(),
});

module.exports = { shiftOpenSchema, shiftCloseSchema };
