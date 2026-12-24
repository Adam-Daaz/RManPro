"use strict";

const express = require("express");
const { provisionTenant } = require("../controllers/tenants");

const router = express.Router();
router.post("/", provisionTenant);
module.exports = router;
