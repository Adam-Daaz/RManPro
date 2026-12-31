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
  // Express 5 makes req.query read-only, so build a request view that
  // carries the csv format flag instead of mutating req.query.
  const patched = Object.create(req);
  Object.defineProperty(patched, "query", {
    value: { ...(req.query || {}), format: "csv" },
    writable: true,
    enumerable: true,
  });
  await getPayroll(patched, res);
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
