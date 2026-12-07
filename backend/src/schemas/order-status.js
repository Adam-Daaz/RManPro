"use strict";

const z = require("zod");

const orderStatusSchema = z.object({
  status: z.enum(["pending", "confirmed", "preparing", "ready", "served", "paid", "cancelled"]),
  source: z.string().trim().max(40).optional(),
});

module.exports = { orderStatusSchema };