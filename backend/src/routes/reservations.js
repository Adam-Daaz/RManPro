"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listReservations,
  createReservation,
  updateReservation,
  seatReservation,
  deleteReservation,
  listServiceRequests,
  createServiceRequest,
  createPublicServiceRequest,
  closeServiceRequest,
  noShowReport,
} = require("../controllers/reservations");

const router = express.Router();

// The cashier runs the book and the service calls; the kitchen and the driver
// have no reason to see guest names and phone numbers.
const posRoles = authorizeRoles("admin", "manager", "cashier", "waiter");

router.get("/", authenticateToken, posRoles, async (req, res) => {
  await listReservations(req, res);
});
router.post("/", authenticateToken, posRoles, async (req, res) => {
  await createReservation(req, res);
});
router.patch("/:id", authenticateToken, posRoles, async (req, res) => {
  await updateReservation(req, res);
});
// Seat the party: opens a dine-in order on its table and marks the table busy.
router.post("/:id/seat", authenticateToken, posRoles, async (req, res) => {
  await seatReservation(req, res);
});
router.delete("/:id", authenticateToken, posRoles, async (req, res) => {
  await deleteReservation(req, res);
});

// No-show report (Phase 9).
router.get("/no-show-report", authenticateToken, posRoles, async (req, res) => {
  await noShowReport(req, res);
});
router.get("/no-shows/report", authenticateToken, posRoles, async (req, res) => {
  await noShowReport(req, res);
});
router.get("/report/no-show", authenticateToken, posRoles, async (req, res) => {
  await noShowReport(req, res);
});

// Service requests live on their own path but in the same controller: one
// migration, one screen, two tables.
const serviceRouter = express.Router();
serviceRouter.get("/", authenticateToken, posRoles, async (req, res) => {
  await listServiceRequests(req, res);
});
serviceRouter.post("/", authenticateToken, posRoles, async (req, res) => {
  await createServiceRequest(req, res);
});
serviceRouter.patch("/:id", authenticateToken, posRoles, async (req, res) => {
  await closeServiceRequest(req, res);
});

// Guest self-order: a table calls for a waiter/bill/water/help without auth.
serviceRouter.post("/public", async (req, res) => {
  await createPublicServiceRequest(req, res);
});

module.exports = router;
module.exports.serviceRouter = serviceRouter;
