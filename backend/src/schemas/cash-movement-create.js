"use strict";

const z = require("zod");

// Must match the CHECK on cash_movements.reason_code in 16_cash_movements.sql.
const PAID_OUT_REASONS = ["supplies", "maintenance", "transport", "staff_advance", "other"];
const CASH_DROP_REASONS = ["mid_shift", "safe_deposit"];
const CASH_MOVEMENT_KINDS = ["paid_out", "cash_drop"];

const cashMovementCreateSchema = z
  .object({
    kind: z.enum(CASH_MOVEMENT_KINDS),
    amount: z.number().positive("amount must be a positive number"),
    reason_code: z.string().trim().min(1, "reason_code is required"),
    notes: z.string().trim().optional(),
  })
  .superRefine((value, ctx) => {
    const allowed = value.kind === "paid_out" ? PAID_OUT_REASONS : CASH_DROP_REASONS;
    if (!allowed.includes(value.reason_code)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reason_code"],
        message: `reason_code must be one of: ${allowed.join(", ")}`,
      });
    }
    if (value.reason_code === "other" && !value.notes) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["notes"],
        message: "notes are required when reason_code is other",
      });
    }
  });

module.exports = {
  cashMovementCreateSchema,
  CASH_MOVEMENT_KINDS,
  PAID_OUT_REASONS,
  CASH_DROP_REASONS,
};
