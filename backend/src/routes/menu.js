"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listMenu,
  createCategory,
  updateCategory,
  deleteCategory,
  createMenuItem,
  updateMenuItem,
  deleteMenuItem,
} = require("../controllers/menu");

const router = express.Router();
const mgmt = authorizeRoles("manager", "admin");

// GET /api/menu - list categories and items
router.get("/", authenticateToken, async (req, res) => {
  await listMenu(req, res);
});

router.post("/categories", authenticateToken, mgmt, async (req, res) => {
  await createCategory(req, res);
});

router.patch("/categories/:id", authenticateToken, mgmt, async (req, res) => {
  await updateCategory(req, res);
});

router.delete("/categories/:id", authenticateToken, mgmt, async (req, res) => {
  await deleteCategory(req, res);
});

router.post("/items", authenticateToken, mgmt, async (req, res) => {
  await createMenuItem(req, res);
});

router.patch("/items/:id", authenticateToken, mgmt, async (req, res) => {
  await updateMenuItem(req, res);
});

router.delete("/items/:id", authenticateToken, mgmt, async (req, res) => {
  await deleteMenuItem(req, res);
});

module.exports = router;
