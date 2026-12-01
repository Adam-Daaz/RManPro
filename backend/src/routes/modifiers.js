"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listModifierGroups,
  createModifierGroup,
  updateModifierGroup,
  deleteModifierGroup,
  addModifierOption,
  updateModifierOption,
  getItemModifiers,
  addComboComponent,
} = require("../controllers/modifiers");
const {
  modifierGroupCreateSchema,
  modifierOptionCreateSchema,
} = require("../schemas");
const { validate } = require("../middleware/validate");

const router = express.Router();

// GET /api/menu/modifier-groups - List modifier groups with options
// Auth: optional (public - POS needs to read menu)
router.get("/modifier-groups", async (req, res) => {
  await listModifierGroups(req, res);
});

// POST /api/menu/modifier-groups - Create new modifier group
// Auth: required (admin)
router.post(
  "/modifier-groups",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  validate(modifierGroupCreateSchema, "body"),
  async (req, res) => {
    await createModifierGroup(req, res);
  }
);

// PATCH /api/menu/modifier-groups/:id - Update modifier group
// Auth: required (admin)
router.patch("/modifier-groups/:id", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await updateModifierGroup(req, res);
});

// DELETE /api/menu/modifier-groups/:id - Delete modifier group
// Auth: required (admin)
router.delete("/modifier-groups/:id", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await deleteModifierGroup(req, res);
});

// POST /api/menu/modifier-groups/:id/modifiers - Add modifier option
// Auth: required (admin)
router.post(
  "/modifier-groups/:id/modifiers",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  validate(modifierOptionCreateSchema, "body"),
  async (req, res) => {
    await addModifierOption(req, res);
  }
);

// PATCH /api/menu/modifiers/:id - Update modifier option
// Auth: required (admin)
router.patch("/modifiers/:id", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await updateModifierOption(req, res);
});

// GET /api/menu/items/:id/modifiers - Get modifiers for a menu item
// Auth: optional (POS needs to read options)
router.get("/items/:id/modifiers", async (req, res) => {
  await getItemModifiers(req, res);
});

// POST /api/menu/items/:id/combo - Add combo component
// Auth: required (admin)
router.post("/items/:id/combo", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await addComboComponent(req, res);
});

module.exports = router;