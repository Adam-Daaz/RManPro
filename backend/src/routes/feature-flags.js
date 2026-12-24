"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { list, get, put } = require("../controllers/feature-flags");

const router = express.Router();
router.use(authenticateToken);
router.use(authorizeRoles("admin", "manager"));

router.get("/", async (req, res) => await list(req, res));
router.get("/:key", async (req, res) => await get(req, res));
router.put("/:key", async (req, res) => await put(req, res));

module.exports = router;