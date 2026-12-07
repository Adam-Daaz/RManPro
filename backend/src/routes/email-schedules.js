"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const c = require("../controllers/email-schedules");

const router = express.Router();
const mgmt = authorizeRoles("admin", "manager");

router.get("/", authenticateToken, mgmt, c.listSchedules);
router.post("/", authenticateToken, mgmt, c.createSchedule);
router.patch("/:id", authenticateToken, mgmt, c.updateSchedule);
router.delete("/:id", authenticateToken, mgmt, c.deleteSchedule);
router.post("/:id/run", authenticateToken, mgmt, c.runNow);

module.exports = router;