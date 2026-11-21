"use strict";

const express = require("express");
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

const router = express.Router();

// GET /api/menu/modifier-groups - List modifier groups with options
router.get("/", async (req, res) => {
  await listModifierGroups(req, res);
});

// POST /api/menu/modifier-groups - Create new modifier group
router.post("/", async (req, res) => {
  await createModifierGroup(req, res);
});

// PATCH /api/menu/modifier-groups/:id - Update modifier group
router.patch("/:id", async (req, res) => {
  await updateModifierGroup(req, res);
});

// DELETE /api/menu/modifier-groups/:id - Delete modifier group
router.delete("/:id", async (req, res) => {
  await deleteModifierGroup(req, res);
});

// POST /api/menu/modifier-groups/:id/modifiers - Add modifier option
router.post("/:id/modifiers", async (req, res) => {
  await addModifierOption(req, res);
});

// PATCH /api/menu/modifiers/:id - Update modifier option
router.patch("/modifiers/:id", async (req, res) => {
  await updateModifierOption(req, res);
});

// GET /api/menu/items/:id/modifiers - Get modifiers for a menu item
router.get("/items/:id/modifiers", async (req, res) => {
  await getItemModifiers(req, res);
});

// POST /api/menu/items/:id/combo - Add combo component
router.post("/items/:id/combo", async (req, res) => {
  await addComboComponent(req, res);
});

module.exports = router;