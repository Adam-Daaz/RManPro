"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  createApiKey,
  listApiKeys,
  revokeApiKey,
} = require("../controllers/integrations");

const router = express.Router();
router.use(authenticateToken);
router.use(authorizeRoles("admin", "manager"));

router.post("/keys", async (req, res) => await createApiKey(req, res));
router.get("/keys", async (req, res) => await listApiKeys(req, res));
router.post("/keys/:id/revoke", async (req, res) => await revokeApiKey(req, res));

module.exports = router;