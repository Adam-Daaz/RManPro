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
  getItemModifierGroups,
  setItemModifierGroups,
} = require("../controllers/modifiers");
const {
  modifierGroupCreateSchema,
  modifierOptionCreateSchema,
} = require("../schemas");
const { validate } = require("../middleware/validate");

const router = express.Router();

// GET /api/menu/modifier-groups - List modifier groups with options
// Auth: required - the list is scoped to the caller's restaurant.
router.get("/modifier-groups", authenticateToken, async (req, res) => {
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
// Auth: required - the item must belong to the caller's restaurant.
router.get("/items/:id/modifiers", authenticateToken, async (req, res) => {
  await getItemModifiers(req, res);
});

// GET /api/menu/items/:id/modifier-groups - groups linked to this item
router.get("/items/:id/modifier-groups", authenticateToken, async (req, res) => {
  await getItemModifierGroups(req, res);
});

// PUT /api/menu/items/:id/modifier-groups - replace the linked groups
router.put(
  "/items/:id/modifier-groups",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    await setItemModifierGroups(req, res);
  }
);

// POST /api/menu/items/:id/combo - Add combo component
// Auth: required (admin)
router.post("/items/:id/combo", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await addComboComponent(req, res);
});

module.exports = router;