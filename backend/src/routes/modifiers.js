"use strict";

const express = require("express");

const { authorizeRoles } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const { modifierGroupCreateSchema, modifierGroupUpdateSchema } = require("../schemas/modifier-group-create");
const {
  modifierOptionCreateSchema, modifierOptionUpdateSchema, itemModifierGroupsSchema, comboSchema,
} = require("../schemas/modifier-option-create");
const c = require("../controllers/modifiers");

// المصادقة تُطبَّق في app.js على كل /api.
const router = express.Router(); //     يُركَّب على /api/menu/modifier-groups
const menuRouter = express.Router(); // يُركَّب على /api/menu
const staff = authorizeRoles("waiter", "cashier", "chef", "manager", "admin");
const managers = authorizeRoles("manager", "admin");

router.get("/", staff, c.listModifierGroups);
router.post("/", managers, validate(modifierGroupCreateSchema), c.createModifierGroup);
router.patch("/:id", managers, validate(modifierGroupUpdateSchema), c.updateModifierGroup);
router.delete("/:id", managers, c.deleteModifierGroup);
router.post("/:id/modifiers", managers, validate(modifierOptionCreateSchema), c.addModifierOption);

menuRouter.patch("/modifiers/:id", managers, validate(modifierOptionUpdateSchema), c.updateModifierOption);
menuRouter.get("/items/:id/modifiers", staff, c.getItemModifiers);
menuRouter.post("/items/:id/modifier-groups", managers, validate(itemModifierGroupsSchema), c.setItemModifierGroups);
menuRouter.post("/items/:id/combo", managers, validate(comboSchema), c.setComboComponents);

module.exports = router;
module.exports.menuRouter = menuRouter;
