"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listRecipes,
  createRecipe,
  getRecipe,
  updateRecipe,
  deleteRecipe,
  getRecipeCost,
  exportRecipePdf,
  getRecipeTargets,
  updateRecipeTargets,
} = require("../controllers/recipes");

const router = express.Router();
const guard = [authenticateToken, authorizeRoles("admin", "manager")];

router.get("/", ...guard, async (req, res) => {
  await listRecipes(req, res);
});
router.post("/", ...guard, async (req, res) => {
  await createRecipe(req, res);
});
router.get("/targets", ...guard, async (req, res) => {
  await getRecipeTargets(req, res);
});
router.patch("/targets", ...guard, async (req, res) => {
  await updateRecipeTargets(req, res);
});
router.get("/:id", ...guard, async (req, res) => {
  await getRecipe(req, res);
});
router.patch("/:id", ...guard, async (req, res) => {
  await updateRecipe(req, res);
});
router.delete("/:id", ...guard, async (req, res) => {
  await deleteRecipe(req, res);
});
router.get("/:id/cost", ...guard, async (req, res) => {
  await getRecipeCost(req, res);
});
router.get("/:id/pdf", ...guard, async (req, res) => {
  await exportRecipePdf(req, res);
});

module.exports = router;
