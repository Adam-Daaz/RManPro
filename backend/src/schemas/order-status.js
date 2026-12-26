"use strict";

const z = require("zod");

const orderStatusSchema = z.object({
  status: z.enum(["pending", "confirmed", "preparing", "ready", "served", "paid", "cancelled"]),
  source: z.string().trim().max(40).optional(),
  // Optional reason for a recall, stored in order_status_log.note.
  reason: z.string().trim().max(300).optional(),
  // Optional idempotency key so a retried status update returns the same result.
  idempotency_key: z.string().trim().max(128).optional(),
  // Recall scope: the whole ticket (default) or only the chosen lines.
  scope: z.enum(["order", "items"]).optional(),
  item_ids: z.array(z.string().guid()).max(200).optional(),
  // A code from cancel_reasons with usage recall or both.
  reason_code: z.string().trim().max(40).optional(),
  // What to do with the stock of the lines an order cancel closes: keep it as
  // it is, return it, or record it as waste.
  disposition: z.enum(["keep", "return", "waste"]).optional(),
});

module.exports = { orderStatusSchema };