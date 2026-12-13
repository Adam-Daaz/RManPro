"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { publicStatus, wipe } = require("../controllers/demo");

const router = express.Router();

// Public on purpose: the login page reads this to show the demo shortcuts.
router.get("/status", (req, res) => publicStatus(req, res));

router.post("/wipe", authenticateToken, authorizeRoles("admin"), async (req, res) => {
  await wipe(req, res);
});

module.exports = router;
