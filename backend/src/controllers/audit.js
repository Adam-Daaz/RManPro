"use strict";

const { pool } = require("../db/pool");

/**
 * GET /api/audit - who did what, scoped to the caller's restaurant.
 * Filters: action, entity_type, entity_id, actor_id, from, to, limit.
 */
function parseDate(value, label) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    const err = new Error(`invalid ${label}`);
    err.status = 400;
    throw err;
  }
  return d.toISOString();
}

function csvCell(value) {
  let v = value == null ? "" : String(value);
  // Neutralize spreadsheet formula injection.
  if (/^[=+\-@]/.test(v)) v = "'" + v;
  return `"${v.replace(/"/g, '""')}"`;
}

async function listAudit(req, res) {
  let fromIso;
  let toIso;
  try {
    fromIso = parseDate(req.query.from, "from");
    toIso = parseDate(req.query.to, "to");
  } catch (e) {
    return res.status(e.status || 400).json({ error: { code: "validation_error", message: e.message } });
  }
  const limit = Math.min(1000, Math.max(1, parseInt(req.query.limit, 10) || 100));

  const { action, entity_type, entity_id, actor_id } = req.query;
  const params = [req.restaurant_id];
  let query = `
    SELECT a.id, a.actor_id, s.name AS actor_name, a.actor_role, a.action,
           a.entity_type, a.entity_id, a.details, a.created_at
      FROM audit_log a
      LEFT JOIN staff s ON s.id = a.actor_id
     WHERE a.restaurant_id = $1`;

  if (action) {
    params.push(action);
    query += ` AND a.action = $${params.length}`;
  }
  if (entity_type) {
    params.push(entity_type);
    query += ` AND a.entity_type = $${params.length}`;
  }
  if (entity_id) {
    params.push(entity_id);
    query += ` AND a.entity_id = $${params.length}`;
  }
  if (actor_id) {
    params.push(actor_id);
    query += ` AND a.actor_id = $${params.length}`;
  }
  if (fromIso) {
    params.push(fromIso);
    query += ` AND a.created_at >= $${params.length}::timestamptz`;
  }
  if (toIso) {
    params.push(toIso);
    query += ` AND a.created_at <= $${params.length}::timestamptz`;
  }

  params.push(limit);
  query += ` ORDER BY a.created_at DESC, a.id DESC LIMIT $${params.length}`;

  const result = await pool.query(query, params);
  if (req.query.format === "csv") {
    const header = ["id", "actor_id", "actor_name", "actor_role", "action", "entity_type", "entity_id", "details", "created_at"];
    const lines = [header.join(",")];
    for (const r of result.rows) {
      lines.push(
        [
          r.id,
          r.actor_id,
          r.actor_name || "",
          r.actor_role || "",
          r.action,
          r.entity_type,
          r.entity_id,
          r.details ? JSON.stringify(r.details) : "",
          r.created_at,
        ]
          .map(csvCell)
          .join(",")
      );
    }
    res.type("text/csv");
    res.set("Content-Disposition", 'attachment; filename="audit-export.csv"');
    res.send(lines.join("\n"));
    return;
  }
  res.json({ entries: result.rows });
}

module.exports = { listAudit };
