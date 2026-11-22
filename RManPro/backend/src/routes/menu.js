"use strict";

const express = require("express");
const { authenticateToken } = require("../middleware/auth");
const { listMenu } = require("../controllers/menu");

const router = express.Router();

// GET /api/menu - list categories and items
router.get("/", authenticateToken, async (req, res) => {
  await listMenu(req, res);
});

module.exports = router;