"use strict";

const z = require("zod");

const ITEM_STATUSES = ["pending", "preparing", "ready", "served", "cancelled"];
// keep   = no stock movement (the behaviour before per-item cancel)
// return = the whole line's materials go back to stock
// waste  = the materials are recorded as waste and stay out of stock
const CANCEL_DISPOSITIONS = ["keep", "return", "waste"];

const itemStatusSchema = z.object({
  status: z.enum(ITEM_STATUSES),
  source: z.string().trim().max(40).optional(),
  reason: z.string().trim().max(300).optional(),
  idempotency_key: z.string().trim().max(128).optional(),
});

const itemsStatusSchema = z.object({
  status: z.enum(["pending", "preparing", "ready", "served"]),
  item_ids: z.array(z.string().guid()).max(200).optional(),
  production_unit_id: z.string().guid().optional(),
  source: z.string().trim().max(40).optional(),
  reason: z.string().trim().max(300).optional(),
});

const itemCancelSchema = z.object({
  // A code from cancel_reasons; the free-text reason stays a note beside it.
  reason_code: z.string().trim().max(40).optional(),
  reason: z.string().trim().max(300).optional(),
  source: z.string().trim().max(40).optional(),
  disposition: z.enum(CANCEL_DISPOSITIONS).optional(),
  // Portions of the line that go back to stock; the rest is waste.
  returned_qty: z.number().nonnegative().optional(),
});

module.exports = {
  ITEM_STATUSES,
  CANCEL_DISPOSITIONS,
  itemStatusSchema,
  itemsStatusSchema,
  itemCancelSchema,
};
