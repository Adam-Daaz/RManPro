"use strict";

const { z } = require("zod");
const { pool } = require("../db/pool");
const { handleError } = require("../lib/http-error");
const { recordAudit } = require("../lib/audit");

const KINDS = ["opening", "closing"];
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;

const ITEM_COLUMNS = "id, checklist_id, label, label_en, is_mandatory, is_active, sort_order, created_at, updated_at";
const RUN_ITEM_COLUMNS =
  "id, run_id, item_id, label, is_mandatory, is_checked, remarks, checked_by, checked_at, sort_order";
// Actions with a second table in FROM must name their own columns, or `id`
// is ambiguous.
const RETURNING_ITEM = ITEM_COLUMNS.split(", ")
  .map((c) => `i.${c}`)
  .join(", ");
const RETURNING_RUN_ITEM = RUN_ITEM_COLUMNS.split(", ")
  .map((c) => `i.${c}`)
  .join(", ");

const labelField = z.string().trim().min(1, "label is required").max(120);

const createItemSchema = z.object({
  label: labelField,
  label_en: z.string().trim().max(120).nullable().optional(),
  is_mandatory: z.boolean().optional(),
  sort_order: z.number().int().min(0).max(999).optional(),
});
const updateItemSchema = z.object({
  label: labelField.optional(),
  label_en: z.string().trim().max(120).nullable().optional(),
  is_mandatory: z.boolean().optional(),
  is_active: z.boolean().optional(),
  sort_order: z.number().int().min(0).max(999).optional(),
});
const checkSchema = z.object({
  is_checked: z.boolean(),
  remarks: z.string().trim().max(300).nullable().optional(),
});

function fail(res, status, code, message, extra) {
  return res.status(status).json({ error: { code, message, ...(extra || {}) } });
}

function invalidInput(res, parsed) {
  return fail(res, 400, "validation_error", "invalid input", { details: parsed.error.format() });
}

// Both lists exist from the first read, so the settings page never has to
// create them. An empty list gates nothing.
async function ensureTemplates(db, restaurantId) {
  await db.query(
    `INSERT INTO checklists (restaurant_id, kind)
     VALUES ($1, 'opening'), ($1, 'closing')
     ON CONFLICT (restaurant_id, kind) DO NOTHING`,
    [restaurantId]
  );
}

// GET /api/checklists — the two templates and their items.
async function listChecklists(req, res) {
  try {
    await ensureTemplates(pool, req.restaurant_id);
    const lists = await pool.query(
      "SELECT id, kind, is_active FROM checklists WHERE restaurant_id = $1 ORDER BY kind",
      [req.restaurant_id]
    );
    const items = await pool.query(
      `SELECT ${ITEM_COLUMNS} FROM checklist_items
        WHERE checklist_id = ANY($1::uuid[])
          AND EXISTS (SELECT 1 FROM checklists c WHERE c.id = checklist_items.checklist_id AND c.restaurant_id = $2)
        ORDER BY sort_order, label`,
      [lists.rows.map((l) => l.id), req.restaurant_id]
    );
    res.json({
      checklists: lists.rows.map((list) => ({
        ...list,
        items: items.rows.filter((i) => i.checklist_id === list.id),
      })),
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

// POST /api/checklists/:id/items — add a line to one template.
async function createItem(req, res) {
  const { id } = req.params;
  if (!UUID_RE.test(id)) return fail(res, 400, "validation_error", "invalid id");
  const parsed = createItemSchema.safeParse(req.body || {});
  if (!parsed.success) return invalidInput(res, parsed);
  const data = parsed.data;
  try {
    const ins = await pool.query(
      `INSERT INTO checklist_items (checklist_id, label, label_en, is_mandatory, sort_order)
       SELECT c.id, $3, $4, $5, $6 FROM checklists c
        WHERE c.id = $1 AND c.restaurant_id = $2
       RETURNING ${ITEM_COLUMNS}`,
      [
        id,
        req.restaurant_id,
        data.label,
        data.label_en || null,
        data.is_mandatory === true,
        data.sort_order || 0,
      ]
    );
    if (ins.rows.length === 0) return fail(res, 404, "not_found", "checklist not found");
    await recordAudit(pool, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: "checklist.item_added",
      entity_type: "checklist_item",
      entity_id: ins.rows[0].id,
      details: { checklist_id: id, label: data.label, is_mandatory: data.is_mandatory === true },
    });
    res.status(201).json({ item: ins.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

// PATCH /api/checklists/items/:itemId — rename, mark mandatory or hide.
async function updateItem(req, res) {
  const { itemId } = req.params;
  if (!UUID_RE.test(itemId)) return fail(res, 400, "validation_error", "invalid item id");
  const parsed = updateItemSchema.safeParse(req.body || {});
  if (!parsed.success) return invalidInput(res, parsed);
  const data = parsed.data;
  try {
    const upd = await pool.query(
      `UPDATE checklist_items i
          SET label = COALESCE($3, i.label),
              label_en = COALESCE($4, i.label_en),
              is_mandatory = COALESCE($5, i.is_mandatory),
              is_active = COALESCE($6, i.is_active),
              sort_order = COALESCE($7, i.sort_order),
              updated_at = now()
         FROM checklists c
        WHERE i.id = $1 AND c.id = i.checklist_id AND c.restaurant_id = $2
        RETURNING ${RETURNING_ITEM}`,
      [
        itemId,
        req.restaurant_id,
        data.label ?? null,
        data.label_en ?? null,
        data.is_mandatory ?? null,
        data.is_active ?? null,
        data.sort_order ?? null,
      ]
    );
    if (upd.rows.length === 0) return fail(res, 404, "not_found", "item not found");
    res.json({ item: upd.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

// DELETE /api/checklists/items/:itemId — hide the line. Runs keep their copy.
async function deactivateItem(req, res) {
  const { itemId } = req.params;
  if (!UUID_RE.test(itemId)) return fail(res, 400, "validation_error", "invalid item id");
  try {
    const upd = await pool.query(
      `UPDATE checklist_items i
          SET is_active = FALSE, updated_at = now()
         FROM checklists c
        WHERE i.id = $1 AND c.id = i.checklist_id AND c.restaurant_id = $2
        RETURNING ${RETURNING_ITEM}`,
      [itemId, req.restaurant_id]
    );
    if (upd.rows.length === 0) return fail(res, 404, "not_found", "item not found");
    res.json({ item: upd.rows[0], deactivated: true });
  } catch (err) {
    handleError(res, err, req);
  }
}

/** Labels of the mandatory lines still unticked in one run. */
async function mandatoryLeft(db, runId, restaurantId) {
  const result = await db.query(
    `SELECT label FROM checklist_run_items
      WHERE run_id = $1 AND is_mandatory AND NOT is_checked
        AND EXISTS (SELECT 1 FROM checklist_runs r WHERE r.id = checklist_run_items.run_id AND r.restaurant_id = $2)
      ORDER BY sort_order, label`,
    [runId, restaurantId]
  );
  return result.rows.map((r) => r.label);
}

/**
 * One run per shift and kind, copied from the template when it is made. Later
 * template edits do not change a run that already exists.
 */
async function ensureRun(db, restaurantId, shiftId, kind, userId) {
  const list = await db.query(
    `SELECT c.id FROM checklists c
      WHERE c.restaurant_id = $1 AND c.kind = $2 AND c.is_active`,
    [restaurantId, kind]
  );
  const listId = list.rows[0] ? list.rows[0].id : null;
  if (!listId) return null;

  // An empty list is not a checklist: no run, and no panel on the shift page.
  const items = await db.query(
    `SELECT COUNT(*)::int AS n FROM checklist_items
      WHERE checklist_id = $1 AND is_active
        AND EXISTS (SELECT 1 FROM checklists c WHERE c.id = checklist_items.checklist_id AND c.restaurant_id = $2)`,
    [listId, restaurantId]
  );
  if (items.rows[0].n === 0) return null;

  const created = await db.query(
    `INSERT INTO checklist_runs (restaurant_id, shift_id, checklist_id, kind, started_by)
     VALUES ($1, $2, $3, $4, (SELECT id FROM staff WHERE id = $5::uuid))
     ON CONFLICT (shift_id, kind) DO NOTHING
     RETURNING id`,
    [restaurantId, shiftId, listId, kind, userId || null]
  );
  if (created.rows.length === 0) {
    const existing = await db.query(
      "SELECT id FROM checklist_runs WHERE shift_id = $1 AND kind = $2 AND restaurant_id = $3",
      [shiftId, kind, restaurantId]
    );
    return existing.rows[0].id;
  }
  const runId = created.rows[0].id;
  await db.query(
    `INSERT INTO checklist_run_items (run_id, item_id, label, is_mandatory, sort_order)
     SELECT $1, i.id, i.label, i.is_mandatory, i.sort_order
       FROM checklist_items i
      WHERE i.checklist_id = $2 AND i.is_active
        AND EXISTS (SELECT 1 FROM checklists c WHERE c.id = i.checklist_id AND c.restaurant_id = $3)
      ORDER BY i.sort_order, i.label`,
    [runId, listId, restaurantId]
  );
  return runId;
}

async function runsOfShift(db, restaurantId, shiftId) {
  const runs = await db.query(
    `SELECT id, shift_id, kind, status, started_by, completed_by, completed_at
       FROM checklist_runs
      WHERE shift_id = $1 AND restaurant_id = $2
      ORDER BY kind`,
    [shiftId, restaurantId]
  );
  if (runs.rows.length === 0) return [];
  const items = await db.query(
    `SELECT ${RUN_ITEM_COLUMNS} FROM checklist_run_items
      WHERE run_id = ANY($1::uuid[])
        AND EXISTS (SELECT 1 FROM checklist_runs r WHERE r.id = checklist_run_items.run_id AND r.restaurant_id = $2)
      ORDER BY sort_order, label`,
    [runs.rows.map((r) => r.id), restaurantId]
  );
  return runs.rows.map((run) => ({
    ...run,
    items: items.rows.filter((i) => i.run_id === run.id),
  }));
}

// GET /api/checklists/shift/:shiftId — the lists for one shift, made if needed.
async function shiftChecklists(req, res) {
  const { shiftId } = req.params;
  if (!UUID_RE.test(shiftId)) return fail(res, 400, "validation_error", "invalid shift id");
  try {
    const shift = await pool.query("SELECT id FROM shifts WHERE id = $1 AND restaurant_id = $2", [
      shiftId,
      req.restaurant_id,
    ]);
    if (shift.rows.length === 0) return fail(res, 404, "not_found", "shift not found");
    for (const kind of KINDS) await ensureRun(pool, req.restaurant_id, shiftId, kind, req.user.sub);
    res.json({ runs: await runsOfShift(pool, req.restaurant_id, shiftId) });
  } catch (err) {
    handleError(res, err, req);
  }
}

/** Complete only when nothing mandatory is left; reopen as soon as one is unticked. */
async function refreshRunStatus(db, runId, userId, restaurantId) {
  const result = await db.query(
    `WITH state AS (
       SELECT COUNT(*) FILTER (WHERE is_mandatory AND NOT is_checked)::int AS left_mandatory
         FROM checklist_run_items WHERE run_id = $1
     )
     UPDATE checklist_runs r
        SET status = CASE WHEN s.left_mandatory = 0 THEN 'complete' ELSE 'open' END,
            completed_at = CASE WHEN s.left_mandatory = 0 THEN COALESCE(r.completed_at, now()) END,
            completed_by = CASE WHEN s.left_mandatory = 0
                                THEN COALESCE(r.completed_by, (SELECT id FROM staff WHERE id = $2::uuid))
                           END
       FROM state s
      WHERE r.id = $1 AND r.restaurant_id = $3
      RETURNING r.status`,
    [runId, userId || null, restaurantId]
  );
  return result.rows[0] ? result.rows[0].status : null;
}

// PATCH /api/checklists/runs/:runId/items/:itemId — tick one line.
async function checkRunItem(req, res) {
  const { runId, itemId } = req.params;
  if (!UUID_RE.test(runId) || !UUID_RE.test(itemId)) {
    return fail(res, 400, "validation_error", "invalid id");
  }
  const parsed = checkSchema.safeParse(req.body || {});
  if (!parsed.success) return invalidInput(res, parsed);
  const data = parsed.data;
  try {
    const upd = await pool.query(
      `UPDATE checklist_run_items i
          SET is_checked = $3,
              remarks = $4,
              checked_by = CASE WHEN $3 THEN (SELECT id FROM staff WHERE id = $6::uuid) END,
              checked_at = CASE WHEN $3 THEN now() END
         FROM checklist_runs r
        WHERE i.id = $1 AND i.run_id = $2 AND r.id = i.run_id AND r.restaurant_id = $5
        RETURNING ${RETURNING_RUN_ITEM}`,
      [itemId, runId, data.is_checked, data.remarks ?? null, req.restaurant_id, req.user.sub || null]
    );
    if (upd.rows.length === 0) return fail(res, 404, "not_found", "item not found");
    res.json({ item: upd.rows[0], status: await refreshRunStatus(pool, runId, req.user.sub, req.restaurant_id) });
  } catch (err) {
    handleError(res, err, req);
  }
}

// POST /api/checklists/runs/:runId/complete — the server decides, not the page.
async function completeRun(req, res) {
  const { runId } = req.params;
  if (!UUID_RE.test(runId)) return fail(res, 400, "validation_error", "invalid run id");
  try {
    const run = await pool.query(
      "SELECT id, shift_id, kind FROM checklist_runs WHERE id = $1 AND restaurant_id = $2",
      [runId, req.restaurant_id]
    );
    if (run.rows.length === 0) return fail(res, 404, "not_found", "run not found");

    const missing = await mandatoryLeft(pool, runId, req.restaurant_id);
    if (missing.length > 0) {
      return fail(res, 400, "mandatory_incomplete", "mandatory checklist items are not checked", {
        missing_items: missing,
      });
    }

    const upd = await pool.query(
      `UPDATE checklist_runs
          SET status = 'complete',
              completed_by = (SELECT id FROM staff WHERE id = $2::uuid),
              completed_at = now(),
              updated_at = now()
        WHERE id = $1 AND restaurant_id = $3
        RETURNING id, shift_id, kind, status, completed_by, completed_at`,
      [runId, req.user.sub || null, req.restaurant_id]
    );
    await recordAudit(pool, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: "checklist.completed",
      entity_type: "checklist_run",
      entity_id: runId,
      details: { shift_id: run.rows[0].shift_id, kind: run.rows[0].kind },
    });
    res.json({ run: upd.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * The shift close asks the run, not the template: the lines this cashier was
 * given when the shift opened are the lines that must be ticked. A line added
 * to the template afterwards does not block a shift already in progress.
 */
async function closingGate(db, restaurantId, shiftId) {
  await ensureRun(db, restaurantId, shiftId, "closing", null);
  const run = await db.query(
    "SELECT id FROM checklist_runs WHERE shift_id = $1 AND kind = 'closing' AND restaurant_id = $2",
    [shiftId, restaurantId]
  );
  if (run.rows.length === 0) return { ok: true };
  const missing = await mandatoryLeft(db, run.rows[0].id, restaurantId);
  return missing.length > 0 ? { ok: false, missing } : { ok: true };
}

/**
 * The opening list is a condition of taking the first order: the cashier must
 * have completed the opening checklist before an order can be confirmed. The
 * run (not today's template) is what is checked, so a line added later does
 * not block a shift already in progress.
 */
async function openingGate(db, restaurantId, shiftId) {
  if (!shiftId) return { ok: true };
  await ensureRun(db, restaurantId, shiftId, "opening", null);
  const run = await db.query(
    "SELECT id FROM checklist_runs WHERE shift_id = $1 AND kind = 'opening' AND restaurant_id = $2",
    [shiftId, restaurantId]
  );
  if (run.rows.length === 0) return { ok: true };
  const missing = await mandatoryLeft(db, run.rows[0].id, restaurantId);
  return missing.length > 0 ? { ok: false, missing } : { ok: true };
}

module.exports = {
  KINDS,
  listChecklists,
  createItem,
  updateItem,
  deactivateItem,
  shiftChecklists,
  checkRunItem,
  completeRun,
  ensureRun,
  closingGate,
  openingGate,
  ensureTemplates,
};
