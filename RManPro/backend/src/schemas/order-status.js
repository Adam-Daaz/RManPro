"use strict";

const z = require("zod");

const orderStatusSchema = z.object({
  status: z.enum(["pending", "confirmed", "preparing", "ready", "served", "paid", "cancelled"]),
});

module.exports = { orderStatusSchema };