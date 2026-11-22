"use strict";

const express = require("express");
const { authenticateToken } = require("../middleware/auth");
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
const menuRouter = express.Router();

// GET /api/menu/modifier-groups - List modifier groups with options
// Auth: optional (public - POS needs to read menu)
router.get("/", async (req, res) => {
  await listModifierGroups(req, res);
});

// POST /api/menu/modifier-groups - Create new modifier group
// Auth: required (admin)
router.post(
  "/",
  authenticateToken,
  express.json({ limit: "1mb" }),
  validate(modifierGroupCreateSchema, "body"),
  async (req, res) => {
    await createModifierGroup(req, res);
  }
);

// PATCH /api/menu/modifier-groups/:id - Update modifier group
// Auth: required (admin)
router.patch("/:id", authenticateToken, async (req, res) => {
  await updateModifierGroup(req, res);
});

// DELETE /api/menu/modifier-groups/:id - Delete modifier group
// Auth: required (admin)
router.delete("/:id", authenticateToken, async (req, res) => {
  await deleteModifierGroup(req, res);
});

// POST /api/menu/modifier-groups/:id/modifiers - Add modifier option
// Auth: required (admin)
router.post(
  "/:id/modifiers",
  authenticateToken,
  express.json({ limit: "1mb" }),
  validate(modifierOptionCreateSchema, "body"),
  async (req, res) => {
    await addModifierOption(req, res);
  }
);

// PATCH /api/menu/modifiers/:id - Update modifier option
// Auth: required (admin)
menuRouter.patch("/modifiers/:id", authenticateToken, async (req, res) => {
  await updateModifierOption(req, res);
});

// GET /api/menu/items/:id/modifiers - Get modifiers for a menu item
// Auth: optional (POS needs to read options)
menuRouter.get("/items/:id/modifiers", async (req, res) => {
  await getItemModifiers(req, res);
});

// POST /api/menu/items/:id/combo - Add combo component
// Auth: required (admin)
menuRouter.post("/items/:id/combo", authenticateToken, async (req, res) => {
  await addComboComponent(req, res);
});

module.exports = router;
module.exports.menuRouter = menuRouter;