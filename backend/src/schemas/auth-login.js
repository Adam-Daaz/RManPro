"use strict";

const z = require("zod");

const loginSchema = z.object({
  phone: z.string().trim().min(1, "phone is required"),
  password: z.string().trim().min(1, "password is required"),
});

module.exports = { loginSchema };