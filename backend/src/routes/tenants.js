"use strict";

const express = require("express");
const { provisionTenant, archiveTenant, restoreTenant } = require("../controllers/tenants");

const router = express.Router();
router.post("/", provisionTenant);
router.post("/:id/archive", archiveTenant);
router.post("/:id/restore", restoreTenant);
module.exports = router;
