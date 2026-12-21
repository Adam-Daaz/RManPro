"use strict";

const { z } = require("zod");
const { pool } = require("../db/pool");
const { handleError } = require("../lib/http-error");
const { recordAudit } = require("../lib/audit");

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;
const CODE_RE = /^[a-z0-9_]{2,40}$/u;
const COLUMNS =
  "id, code, name, name_en, requires_manager, is_active, sort_order, usage, default_mode, created_at, updated_at";

// One list serves two jobs: cancelling a line and recalling a ticket. `usage`
// says where a reason shows up, so the kitchen recall dialog never lists the
// cancellation reasons.
const USAGE_VALUES = ["cancel", "recall", "both"];

const baseShape = {
  code: z.string().trim().regex(CODE_RE, "code must be lowercase letters, digits or _ (2-40)"),
  name: z.string().trim().min(1, "name is required").max(80),
  name_en: z.string().trim().max(80).nullable().optional(),
  requires_manager: z.boolean().optional(),
  sort_order: z.number().int().min(0).max(999).optional(),
  usage: z.enum(USAGE_VALUES).optional(),
  // Preselected stock choice in the cancel dialog; the API still needs an
  // explicit mode. null clears it.
  default_mode: z.enum(["return", "waste"]).nullable().optional(),
};
const createSchema = z.object(baseShape);
const updateSchema = z.object({
  name: baseShape.name.optional(),
  name_en: baseShape.name_en,
  requires_manager: baseShape.requires_manager,
  is_active: z.boolean().optional(),
  sort_order: baseShape.sort_order,
  usage: baseShape.usage,
  default_mode: baseShape.default_mode,
});

function validationError(res, parsed) {
  return res.status(400).json({
    error: { code: "validation_error", message: "invalid input", details: parsed.error.format() },
  });
}

// GET /api/cancel-reasons — the picker's list. Defaults appear the first time,
// so a restaurant made after the migration is never without a reason.
async function listReasons(req, res) {
  try {
    await pool.query("SELECT ensure_default_cancel_reasons($1)", [req.restaurant_id]);
    await pool.query("SELECT ensure_default_recall_reasons($1)", [req.restaurant_id]);
    const includeInactive =
      req.query.include_inactive === "1" || req.query.include_inactive === "true";
    const usage = USAGE_VALUES.includes(req.query.usage) ? req.query.usage : null;
    const result = await pool.query(
      `SELECT ${COLUMNS} FROM cancel_reasons
        WHERE restaurant_id = $1 ${includeInactive ? "" : "AND is_active"}
          AND ($2::text IS NULL OR usage = $2 OR usage = 'both')
        ORDER BY sort_order, name`,
      [req.restaurant_id, usage]
    );
    res.json({ reasons: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function createReason(req, res) {
  const parsed = createSchema.safeParse(req.body || {});
  if (!parsed.success) return validationError(res, parsed);
  const data = parsed.data;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const dup = await client.query(
      "SELECT 1 FROM cancel_reasons WHERE restaurant_id = $1 AND lower(code) = lower($2)",
      [req.restaurant_id, data.code]
    );
    if (dup.rows.length > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: { code: "duplicate_code", message: "reason code exists" } });
    }
    const ins = await client.query(
      `INSERT INTO cancel_reasons
         (restaurant_id, code, name, name_en, requires_manager, sort_order, usage, default_mode)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING ${COLUMNS}`,
      [
        req.restaurant_id,
        data.code,
        data.name,
        data.name_en || null,
        data.requires_manager === true,
        data.sort_order || 0,
        data.usage || "cancel",
        data.default_mode || null,
      ]
    );
    await recordAudit(client, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: "cancel_reason.created",
      entity_type: "cancel_reason",
      entity_id: ins.rows[0].id,
      details: { code: data.code, name: data.name },
    });
    await client.query("COMMIT");
    res.status(201).json({ reason: ins.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

async function updateReason(req, res) {
  const { id } = req.params;
  if (!UUID_RE.test(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }
  const parsed = updateSchema.safeParse(req.body || {});
  if (!parsed.success) return validationError(res, parsed);
  const data = parsed.data;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const upd = await client.query(
      `UPDATE cancel_reasons
          SET name = COALESCE($3, name),
              name_en = COALESCE($4, name_en),
              requires_manager = COALESCE($5, requires_manager),
              is_active = COALESCE($6, is_active),
              sort_order = COALESCE($7, sort_order),
              usage = COALESCE($8, usage),
              default_mode = CASE WHEN $9::boolean THEN $10::text ELSE default_mode END,
              updated_at = now()
        WHERE id = $1 AND restaurant_id = $2
        RETURNING ${COLUMNS}`,
      [
        id.trim(),
        req.restaurant_id,
        data.name ?? null,
        data.name_en ?? null,
        data.requires_manager ?? null,
        data.is_active ?? null,
        data.sort_order ?? null,
        data.usage ?? null,
        data.default_mode !== undefined,
        data.default_mode ?? null,
      ]
    );
    if (upd.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "reason not found" } });
    }
    await recordAudit(client, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: "cancel_reason.updated",
      entity_type: "cancel_reason",
      entity_id: upd.rows[0].id,
      details: { code: upd.rows[0].code, is_active: upd.rows[0].is_active },
    });
    await client.query("COMMIT");
    res.json({ reason: upd.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

module.exports = { listReasons, createReason, updateReason, CODE_RE };
