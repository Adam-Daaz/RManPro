"use strict";

const z = require("zod");

const optionBase = z.object({
  name: z.string().trim().min(1, "name is required").max(100),
  price_delta: z.number().min(-100000).max(100000).default(0),
  is_size: z.boolean().default(false),
  is_available: z.boolean().default(true),
  sort_order: z.number().int().default(0),
});

const modifierOptionCreateSchema = optionBase;
const modifierOptionUpdateSchema = optionBase.partial();

// ربط مجموعات بصنف (استبدال كامل للمجموعة الحالية)
const itemModifierGroupsSchema = z.object({
  groups: z
    .array(
      z.object({
        group_id: z.guid(),
        min_select_override: z.number().int().nonnegative().nullable().optional(),
        max_select_override: z.number().int().min(1).nullable().optional(),
        sort_order: z.number().int().optional(),
      })
    )
    .max(50),
});

// مكوّنات وجبة مركّبة (استبدال كامل)
const comboSchema = z.object({
  components: z
    .array(
      z.object({
        component_item_id: z.guid(),
        qty: z.number().positive().max(100).default(1),
        is_swappable: z.boolean().default(false),
        sort_order: z.number().int().optional(),
      })
    )
    .max(50),
});

module.exports = { modifierOptionCreateSchema, modifierOptionUpdateSchema, itemModifierGroupsSchema, comboSchema };
