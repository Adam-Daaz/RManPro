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
  listRecipeCategories,
  createRecipeCategory,
  updateRecipeCategory,
  deleteRecipeCategory,
  getRecipeOptions,
  getSalesMix,
  getPurchasePlan,
  getWasteReport,
  getRecipeHistory,
  applySuggestedPrice,
  previewRecipeImport,
  commitRecipeImport,
  recipeImportTemplate,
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

router.get("/categories", ...guard, async (req, res) => {
  await listRecipeCategories(req, res);
});
router.post("/categories", ...guard, async (req, res) => {
  await createRecipeCategory(req, res);
});
router.patch("/categories/:id", ...guard, async (req, res) => {
  await updateRecipeCategory(req, res);
});
router.delete("/categories/:id", ...guard, async (req, res) => {
  await deleteRecipeCategory(req, res);
});

router.get("/options", ...guard, async (req, res) => {
  await getRecipeOptions(req, res);
});
router.get("/sales-mix", ...guard, async (req, res) => {
  await getSalesMix(req, res);
});
router.get("/purchase-plan", ...guard, async (req, res) => {
  await getPurchasePlan(req, res);
});
router.get("/waste-report", ...guard, async (req, res) => {
  await getWasteReport(req, res);
});

router.get("/import/template", ...guard, (req, res) => {
  recipeImportTemplate(req, res);
});
router.post("/import/preview", ...guard, async (req, res) => {
  await previewRecipeImport(req, res);
});
router.post("/import/commit", ...guard, async (req, res) => {
  await commitRecipeImport(req, res);
});

router.get("/:id/history", ...guard, async (req, res) => {
  await getRecipeHistory(req, res);
});
router.post("/:id/apply-price", ...guard, async (req, res) => {
  await applySuggestedPrice(req, res);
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
