"use strict";

const z = require("zod");

const STATIONS = ["kitchen", "bar", "cashier"];
const ROLES = ["admin", "manager", "cashier", "waiter", "chef", "driver"];
const text = (max) => z.string().trim().min(1).max(max);

/* ── القائمة ── */
const categoryBase = z.object({
  name: text(80),
  name_en: z.string().trim().max(80).nullable().optional(),
  station: z.enum(STATIONS).default("kitchen"),
  sort_order: z.number().int().default(0),
});
const categoryCreateSchema = categoryBase;
const categoryUpdateSchema = categoryBase.partial().extend({ is_active: z.boolean().optional() });
const categoryReorderSchema = z.object({ ids: z.array(z.guid()).min(1).max(200) });

const ingredientSchema = z.object({ inventory_item_id: z.guid(), qty_per_unit: z.number().positive().max(1_000_000) });
const ingredientsField = z.array(ingredientSchema).max(50);

const itemBase = z.object({
  category_id: z.guid(),
  code: z.string().trim().min(1).max(30).nullable().optional(),
  name: text(120),
  name_en: z.string().trim().max(120).nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
  price: z.number().nonnegative().max(1_000_000),
  cost: z.number().nonnegative().max(1_000_000).nullable().optional(),
  is_available: z.boolean().default(true),
  image_url: z.string().trim().max(500).nullable().optional(),
  sort_order: z.number().int().default(0),
});
const itemCreateSchema = itemBase.extend({ ingredients: ingredientsField.optional() });
const itemUpdateSchema = itemBase.partial().extend({ is_active: z.boolean().optional(), ingredients: ingredientsField.optional() });
const itemToggleSchema = z.object({ is_available: z.boolean() });
const recipeSchema = z.object({ ingredients: ingredientsField });

/* ── الطاولات ── */
const tableBase = z.object({
  table_number: z.number().int().min(1).max(9999),
  capacity: z.number().int().min(1).max(100).default(4),
  area: z.string().trim().max(40).nullable().optional(),
});
const tableCreateSchema = tableBase;
const tableUpdateSchema = tableBase.partial().extend({ is_active: z.boolean().optional() });
const tableStatusSchema = z.object({ status: z.enum(["free", "occupied", "reserved", "cleaning"]) });

/* ── الموظفون ── */
const phone = z.string().trim().regex(/^\+?[0-9]{7,15}$/, "phone must be 7-15 digits");
const pin = z.string().regex(/^[0-9]{6}$/, "pin must be exactly 6 digits");
const password = z.string().min(10, "password must be at least 10 characters").max(100);

const staffCreateSchema = z
  .object({
    name: text(100),
    phone,
    role: z.enum(ROLES),
    password: password.optional(),
    pin: pin.optional(),
    monthly_salary: z.number().nonnegative().max(10_000_000).optional(),
    hired_at: z.coerce.date().optional(),
  })
  .refine((s) => s.password || s.pin, { message: "send a password or a 6-digit pin", path: ["password"] })
  .refine((s) => !["admin", "manager"].includes(s.role) || s.password, { message: "admin/manager accounts need a password", path: ["password"] });

const staffUpdateSchema = z.object({
  name: text(100).optional(),
  phone: phone.optional(),
  role: z.enum(ROLES).optional(),
  password: password.optional(),
  pin: pin.optional(),
  monthly_salary: z.number().nonnegative().max(10_000_000).nullable().optional(),
  hired_at: z.coerce.date().nullable().optional(),
  is_active: z.boolean().optional(),
});

module.exports = {
  categoryCreateSchema, categoryUpdateSchema, categoryReorderSchema,
  itemCreateSchema, itemUpdateSchema, itemToggleSchema, recipeSchema,
  tableCreateSchema, tableUpdateSchema, tableStatusSchema,
  staffCreateSchema, staffUpdateSchema,
};
