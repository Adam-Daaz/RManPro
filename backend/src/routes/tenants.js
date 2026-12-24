"use strict";

const express = require("express");
const { provisionTenant, archiveTenant, restoreTenant, exportTenant } = require("../controllers/tenants");

const router = express.Router();
router.post("/", provisionTenant);
router.post("/:id/archive", archiveTenant);
router.post("/:id/restore", restoreTenant);
router.get("/:id/export", exportTenant);
module.exports = router;
