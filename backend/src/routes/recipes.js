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
  const { getTargets } = require("../controllers/recipes");
  // fallback: reuse update? Instead call a small inline
  const { pool } = require("../db/pool");
  const r = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [req.restaurant_id]);
  const s = (r.rows[0] && r.rows[0].settings) || {};
  const t = s.recipe_targets || {};
  res.json({ targets: { fc_pct: Number(t.fc_pct) || 30, tc_pct: Number(t.tc_pct) || 35 } });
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

module.exports = router;
