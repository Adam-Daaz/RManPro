"use strict";

const express = require("express");
const { pool } = require("../db/pool");

const router = express.Router();

router.get("/", async (req, res) => {
  const lines = [];
  lines.push("# HELP process_uptime_seconds Process uptime");
  lines.push("# TYPE process_uptime_seconds gauge");
  lines.push(`process_uptime_seconds ${process.uptime()}`);
  lines.push("# HELP nodejs_heap_size_used_bytes Used heap size");
  lines.push("# TYPE nodejs_heap_size_used_bytes gauge");
  lines.push(`nodejs_heap_size_used_bytes ${process.memoryUsage().heapUsed}`);
  try {
    const { rows } = await pool.query("SELECT count(*)::int AS c FROM orders");
    lines.push("# HELP rman_orders_total Total orders");
    lines.push("# TYPE rman_orders_total counter");
    lines.push(`rman_orders_total ${rows[0].c}`);
  } catch (e) {
    // ignore
  }
  res.type("text/plain").send(lines.join("\n") + "\n");
});

module.exports = router;