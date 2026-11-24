"use strict";

const z = require("zod");

const printJobCreateSchema = z
  .object({
    order_id: z.guid(),
    type: z.enum(["kitchen_ticket", "receipt"]),
    station: z.enum(["kitchen", "bar"]).optional(), // للمطبخ فقط؛ بدونه تُطبع كل الأقسام
    reason: z.string().trim().min(3).max(200).optional(), // إلزامي من الطباعة الثانية فما فوق
  })
  .refine((b) => b.type === "kitchen_ticket" || !b.station, { message: "station applies to kitchen tickets only", path: ["station"] });

const agentClaimSchema = z.object({
  stations: z.array(z.enum(["kitchen", "bar", "cashier"])).min(1).max(3).default(["kitchen", "bar", "cashier"]),
  printer_name: z.string().trim().max(80).optional(),
});

const agentResultSchema = z
  .object({ status: z.enum(["printed", "failed"]), error: z.string().trim().max(300).optional() })
  .refine((b) => b.status !== "failed" || b.error, { message: "error is required when status is failed", path: ["error"] });

module.exports = { printJobCreateSchema, agentClaimSchema, agentResultSchema };
