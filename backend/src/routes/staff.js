"use strict";

const express = require("express");

const { authorizeRoles } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const { staffCreateSchema, staffUpdateSchema } = require("../schemas/admin");
const c = require("../controllers/staff");

// المصادقة تُطبَّق في app.js على كل /api. المدير والأدمن فقط (والقيود الدقيقة داخل المتحكم).
const router = express.Router();
router.use(authorizeRoles("manager", "admin"));

router.get("/", c.listStaff);
router.post("/", validate(staffCreateSchema), c.createStaff);
router.patch("/:id", validate(staffUpdateSchema), c.updateStaff);
router.delete("/:id", c.deactivateStaff);

module.exports = router;
