"use strict";

const crypto = require("node:crypto");
const express = require("express");

const { printAgentSecret } = require("../config");
const { authorizeRoles } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const { HttpError } = require("../lib/http-error");
const { printJobCreateSchema, agentClaimSchema, agentResultSchema } = require("../schemas/print");
const c = require("../controllers/print");

// ── موظفون: /api/print (JWT مطبَّق في app.js) ──
const router = express.Router();
const viewers = authorizeRoles("waiter", "chef", "cashier", "manager", "admin");
const operators = authorizeRoles("chef", "cashier", "manager", "admin");

router.get("/jobs", viewers, c.listJobs);
router.get("/jobs/:id", viewers, c.getJob);
router.post("/jobs", operators, validate(printJobCreateSchema), c.createJob);
router.post("/jobs/:id/retry", operators, c.retryJob);
router.post("/jobs/:id/cancel", operators, c.cancelJob);
router.get("/printers", viewers, c.listPrinters);

// ── agent: /printing/agent — توكن جهاز "X-Print-Token: <restaurant_id>:<PRINT_AGENT_TOKEN>" ──
const agentRouter = express.Router();

function agentAuth(req, _res, next) {
  if (!printAgentSecret) return next(new HttpError(503, "agent_disabled", "print agent endpoints are disabled: PRINT_AGENT_TOKEN is not set"));
  const [restaurantId, ...rest] = String(req.get("X-Print-Token") || "").split(":");
  const secret = rest.join(":");
  const a = Buffer.from(secret);
  const b = Buffer.from(printAgentSecret);
  const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!valid || !/^[0-9a-f-]{36}$/i.test(restaurantId)) return next(new HttpError(401, "unauthenticated", "invalid print token"));
  req.restaurant_id = restaurantId;
  next();
}

agentRouter.use(agentAuth);
agentRouter.post("/claim", validate(agentClaimSchema), c.claim);
agentRouter.post("/jobs/:id/result", validate(agentResultSchema), c.reportResult);

module.exports = router;
module.exports.agentRouter = agentRouter;
