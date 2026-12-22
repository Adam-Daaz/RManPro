"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listChecklists,
  createItem,
  updateItem,
  deactivateItem,
  shiftChecklists,
  checkRunItem,
  completeRun,
} = require("../controllers/checklists");

const router = express.Router();
// The people who actually open and close the shop tick the lines.
const workers = authorizeRoles("admin", "manager", "cashier", "waiter", "chef");
const mgmt = authorizeRoles("admin", "manager");

router.get("/", authenticateToken, workers, listChecklists);

// Items belong to the template, so only management edits them.
router.post("/:id/items", authenticateToken, mgmt, createItem);
router.patch("/items/:itemId", authenticateToken, mgmt, updateItem);
router.delete("/items/:itemId", authenticateToken, mgmt, deactivateItem);

// Runs are tied to a shift.
router.get("/shift/:shiftId", authenticateToken, workers, shiftChecklists);
router.patch("/runs/:runId/items/:itemId", authenticateToken, workers, checkRunItem);
router.post("/runs/:runId/complete", authenticateToken, workers, completeRun);

module.exports = router;
