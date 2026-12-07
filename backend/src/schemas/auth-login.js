"use strict";

const z = require("zod");

const loginSchema = z.object({
  phone: z.string().trim().min(1, "phone is required"),
  password: z.string().trim().min(1, "password is required"),
  mfa_code: z.string().trim().optional(),
  device_id: z.string().trim().optional(),
  device_name: z.string().trim().optional(),
});

module.exports = { loginSchema };