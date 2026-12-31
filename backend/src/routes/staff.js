"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listStaff,
  createStaff,
  updateStaff,
  deleteStaff,
  listSchedules,
  createSchedule,
  deleteSchedule,
  checkIn,
  checkOut,
  getAttendance,
  getPayroll,
  suggestSchedule,
} = require("../controllers/staff");

const router = express.Router();
const mgmt = authorizeRoles("manager", "admin");

router.get("/payroll", authenticateToken, mgmt, async (req, res) => {
  await getPayroll(req, res);
});

router.get("/payroll/export", authenticateToken, mgmt, async (req, res) => {
  req.query = req.query || {};
  req.query.format = "csv";
  await getPayroll(req, res);
});

router.get("/schedule/suggest", authenticateToken, mgmt, async (req, res) => {
  await suggestSchedule(req, res);
});

router.get("/schedules", authenticateToken, async (req, res) => {
  await listSchedules(req, res);
});

router.post("/schedules", authenticateToken, mgmt, async (req, res) => {
  await createSchedule(req, res);
});

router.delete("/schedules/:id", authenticateToken, mgmt, async (req, res) => {
  await deleteSchedule(req, res);
});

router.post("/:id/check-in", authenticateToken, async (req, res) => {
  await checkIn(req, res);
});

router.post("/:id/check-out", authenticateToken, async (req, res) => {
  await checkOut(req, res);
});

router.get("/:id/attendance", authenticateToken, mgmt, async (req, res) => {
  await getAttendance(req, res);
});

// Staff rows include monthly_salary, so the list is management-only.
router.get("/", authenticateToken, mgmt, async (req, res) => {
  await listStaff(req, res);
});

router.post("/", authenticateToken, mgmt, async (req, res) => {
  await createStaff(req, res);
});

router.patch("/:id", authenticateToken, mgmt, async (req, res) => {
  await updateStaff(req, res);
});

router.delete("/:id", authenticateToken, mgmt, async (req, res) => {
  await deleteStaff(req, res);
});

module.exports = router;