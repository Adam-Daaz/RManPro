"use strict";

const z = require("zod");

const orderStatusSchema = z.object({
  status: z.enum(["pending", "confirmed", "preparing", "ready", "served", "paid", "cancelled"]),
  source: z.string().trim().max(40).optional(),
  // Optional reason for a recall, stored in order_status_log.note.
  reason: z.string().trim().max(300).optional(),
});

module.exports = { orderStatusSchema };