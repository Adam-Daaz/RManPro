"use strict";

const z = require("zod");

const groupBase = z.object({
  name: z.string().trim().min(1, "name is required").max(100),
  selection_type: z.enum(["single", "multi"]).default("single"),
  min_select: z.number().int().nonnegative().default(0),
  max_select: z.number().int().min(1).nullable().optional(), // null/غير محدد = بلا سقف
  required: z.boolean().default(false),
  sort_order: z.number().int().default(0),
});

// نفس قيود CHECK في القاعدة، لتصل رسالة واضحة بدل 23514
const groupRules = [
  (g) => !g.required || g.min_select >= 1 || { message: "required groups need min_select >= 1", path: ["min_select"] },
  (g) => g.max_select == null || g.max_select >= g.min_select || { message: "max_select must be >= min_select", path: ["max_select"] },
  (g) => g.selection_type !== "single" || g.max_select == null || g.max_select <= 1 || { message: "single groups allow max_select 1", path: ["max_select"] },
];
const withRules = (schema) =>
  groupRules.reduce(
    (s, rule) =>
      s.superRefine((g, ctx) => {
        const r = rule(g);
        if (r !== true) ctx.addIssue({ code: "custom", ...r });
      }),
    schema
  );

const modifierGroupCreateSchema = withRules(groupBase);
const modifierGroupUpdateSchema = groupBase.partial().extend({ is_active: z.boolean().optional() });

module.exports = { modifierGroupCreateSchema, modifierGroupUpdateSchema };
