"use strict";

const { z } = require("zod");
const { pool } = require("../db/pool");
const { handleError } = require("../lib/http-error");
const { recordAudit } = require("../lib/audit");

const STATION_KINDS = ["kitchen", "bar", "cashier"];
const PRINTER_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const UNIT_COLUMNS =
  "id, branch_id, name, name_en, station_kind, printer_key, print_enabled, kds_enabled, warning_minutes, is_default, is_active, sort_order, created_at, updated_at";

const baseShape = {
  name: z.string().trim().min(1, "name is required").max(80),
  name_en: z.string().trim().max(80).nullable().optional(),
  branch_id: z.string().uuid().nullable().optional(),
  station_kind: z.enum(STATION_KINDS).optional(),
  printer_key: z
    .string()
    .trim()
    .regex(PRINTER_KEY_RE, "printer_key must be lowercase letters, digits, - or _")
    .nullable()
    .optional(),
  print_enabled: z.boolean().optional(),
  kds_enabled: z.boolean().optional(),
  // NULL means "use the restaurant overdue limit" (alerts.overdue_minutes).
  warning_minutes: z.number().int().min(1).max(720).nullable().optional(),
  is_default: z.boolean().optional(),
  sort_order: z.number().int().optional(),
};

const createSchema = z.object(baseShape);
const updateSchema = z.object({
  ...baseShape,
  name: baseShape.name.optional(),
  is_active: z.boolean().optional(),
});
const settingsSchema = z.object({ auto_kitchen_tickets: z.boolean() });

function validationError(res, parsed) {
  return res.status(400).json({
    error: { code: "validation_error", message: "invalid input", details: parsed.error.format() },
  });
}

async function assertBranchOwned(db, restaurantId, branchId) {
  if (!branchId) return true;
  const r = await db.query("SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2", [
    branchId,
    restaurantId,
  ]);
  return r.rows.length > 0;
}

// GET /api/production-units — creates the three starter units the first time a
// restaurant opens the screen, so a restaurant made after the migration is not empty.
async function listUnits(req, res) {
  try {
    await pool.query("SELECT ensure_default_production_units($1)", [req.restaurant_id]);
    const includeInactive = req.query.include_inactive === "1" || req.query.include_inactive === "true";
    const params = [req.restaurant_id];
    let branchFilter = "";
    if (req.query.branch_id) {
      params.push(String(req.query.branch_id));
      branchFilter = `AND (pu.branch_id IS NULL OR pu.branch_id = $${params.length}::uuid)`;
    }
    const result = await pool.query(
      `SELECT ${UNIT_COLUMNS.split(", ").map((c) => `pu.${c}`).join(", ")},
              (SELECT COUNT(*)::int FROM categories c WHERE c.production_unit_id = pu.id) AS categories_count,
              (SELECT COUNT(*)::int FROM menu_items mi WHERE mi.production_unit_id = pu.id) AS items_count
         FROM production_units pu
        WHERE pu.restaurant_id = $1 ${includeInactive ? "" : "AND pu.is_active"} ${branchFilter}
        ORDER BY pu.sort_order, pu.name`,
      params
    );
    res.json({ units: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function clearOtherDefaults(client, restaurantId, branchId, exceptId) {
  await client.query(
    `UPDATE production_units SET is_default = FALSE
      WHERE restaurant_id = $1 AND is_default
        AND branch_id IS NOT DISTINCT FROM $2::uuid
        AND ($3::uuid IS NULL OR id <> $3::uuid)`,
    [restaurantId, branchId || null, exceptId || null]
  );
}

// POST /api/production-units
async function createUnit(req, res) {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  const d = parsed.data;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (!(await assertBranchOwned(client, req.restaurant_id, d.branch_id))) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
    }
    if (d.is_default) await clearOtherDefaults(client, req.restaurant_id, d.branch_id, null);

    const ins = await client.query(
      `INSERT INTO production_units
         (restaurant_id, branch_id, name, name_en, station_kind, printer_key, print_enabled, kds_enabled, warning_minutes, is_default, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING ${UNIT_COLUMNS}`,
      [
        req.restaurant_id,
        d.branch_id || null,
        d.name,
        d.name_en || null,
        d.station_kind || "kitchen",
        d.printer_key || null,
        d.print_enabled ?? true,
        d.kds_enabled ?? true,
        d.warning_minutes ?? null,
        d.is_default ?? false,
        d.sort_order ?? 0,
      ]
    );
    await recordAudit(client, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: "production_unit.created",
      entity_type: "production_unit",
      entity_id: ins.rows[0].id,
      details: { name: d.name, station_kind: ins.rows[0].station_kind, branch_id: d.branch_id || null },
    });
    await client.query("COMMIT");
    res.status(201).json({ unit: ins.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "a production unit with this name already exists" } });
    }
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

// PATCH /api/production-units/:id
async function updateUnit(req, res) {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  const d = parsed.data;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT ${UNIT_COLUMNS} FROM production_units WHERE id = $1 AND restaurant_id = $2 FOR UPDATE`,
      [req.params.id, req.restaurant_id]
    );
    if (found.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "production unit not found" } });
    }
    const before = found.rows[0];

    if (d.branch_id !== undefined && !(await assertBranchOwned(client, req.restaurant_id, d.branch_id))) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
    }
    // The default unit is the fallback for every unrouted item: it cannot be turned
    // off or un-defaulted here. Make another unit the default instead.
    if (before.is_default && (d.is_active === false || d.is_default === false)) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: { code: "default_unit", message: "make another unit the default first" },
      });
    }

    const next = {
      branch_id: d.branch_id !== undefined ? d.branch_id : before.branch_id,
      is_default: d.is_default ?? before.is_default,
    };
    if (next.is_default) await clearOtherDefaults(client, req.restaurant_id, next.branch_id, before.id);

    const sets = [];
    const values = [];
    for (const key of [
      "name",
      "name_en",
      "branch_id",
      "station_kind",
      "printer_key",
      "print_enabled",
      "kds_enabled",
      "warning_minutes",
      "is_default",
      "is_active",
      "sort_order",
    ]) {
      if (d[key] !== undefined) {
        values.push(d[key] === "" ? null : d[key]);
        sets.push(`${key} = $${values.length}`);
      }
    }
    if (sets.length === 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: { code: "validation_error", message: "no fields to update" } });
    }
    values.push(before.id, req.restaurant_id);
    const upd = await client.query(
      `UPDATE production_units SET ${sets.join(", ")}
        WHERE id = $${values.length - 1} AND restaurant_id = $${values.length}
        RETURNING ${UNIT_COLUMNS}`,
      values
    );

    // Keep the legacy categories.station in step with the unit's kind, so the
    // reports and the offline menu that still read it stay correct.
    if (d.station_kind !== undefined && d.station_kind !== before.station_kind) {
      await client.query(
        "UPDATE categories SET station = $1, updated_at = now() WHERE production_unit_id = $2 AND restaurant_id = $3",
        [d.station_kind, before.id, req.restaurant_id]
      );
    }

    await recordAudit(client, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: "production_unit.updated",
      entity_type: "production_unit",
      entity_id: before.id,
      details: { name: upd.rows[0].name, changes: d },
    });
    await client.query("COMMIT");
    res.json({ unit: upd.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "a production unit with this name already exists" } });
    }
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

// DELETE /api/production-units/:id — hard delete when nothing points at it, otherwise deactivate.
async function deleteUnit(req, res) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT id, name, is_default FROM production_units WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [req.params.id, req.restaurant_id]
    );
    if (found.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "production unit not found" } });
    }
    const unit = found.rows[0];
    if (unit.is_default) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: { code: "default_unit", message: "make another unit the default first" } });
    }

    const refs = await client.query(
      `SELECT (SELECT COUNT(*)::int FROM categories WHERE production_unit_id = $1 AND restaurant_id = $2)
            + (SELECT COUNT(*)::int FROM menu_items WHERE production_unit_id = $1 AND restaurant_id = $2)
            + (SELECT COUNT(*)::int FROM order_items WHERE production_unit_id = $1 AND restaurant_id = $2) AS n`,
      [unit.id, req.restaurant_id]
    );
    const inUse = refs.rows[0].n > 0;
    if (inUse) {
      // Orders keep pointing at it for history; categories and items fall back to the default.
      await client.query(
        "UPDATE categories SET production_unit_id = NULL, updated_at = now() WHERE production_unit_id = $1 AND restaurant_id = $2",
        [unit.id, req.restaurant_id]
      );
      await client.query(
        "UPDATE menu_items SET production_unit_id = NULL, updated_at = now() WHERE production_unit_id = $1 AND restaurant_id = $2",
        [unit.id, req.restaurant_id]
      );
      await client.query("UPDATE production_units SET is_active = FALSE WHERE id = $1 AND restaurant_id = $2", [unit.id, req.restaurant_id]);
    } else {
      await client.query("DELETE FROM production_units WHERE id = $1 AND restaurant_id = $2", [unit.id, req.restaurant_id]);
    }
    await recordAudit(client, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: inUse ? "production_unit.deactivated" : "production_unit.deleted",
      entity_type: "production_unit",
      entity_id: unit.id,
      details: { name: unit.name },
    });
    await client.query("COMMIT");
    res.json({ deleted: !inUse, deactivated: inUse });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

// GET /api/production-units/resolve?menu_item_id=&branch_id= — which unit an item would go to.
async function resolveUnit(req, res) {
  const itemId = String(req.query.menu_item_id || "");
  if (!z.string().uuid().safeParse(itemId).success) {
    return res.status(400).json({ error: { code: "validation_error", message: "menu_item_id (uuid) is required" } });
  }
  let branchId = req.query.branch_id ? String(req.query.branch_id) : null;
  if (branchId && !z.string().uuid().safeParse(branchId).success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
  }
  try {
    if (!(await assertBranchOwned(pool, req.restaurant_id, branchId))) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
    }
    const item = await pool.query("SELECT 1 FROM menu_items WHERE id = $1 AND restaurant_id = $2", [itemId, req.restaurant_id]);
    if (item.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "menu item not found" } });
    }
    const r = await pool.query(
      `SELECT pu.id, pu.name, pu.station_kind, pu.printer_key
         FROM production_units pu
        WHERE pu.id = resolve_production_unit($1, $2, $3) AND pu.restaurant_id = $1`,
      [req.restaurant_id, branchId, itemId]
    );
    res.json({ unit: r.rows[0] || null });
  } catch (err) {
    handleError(res, err, req);
  }
}

// GET/PATCH /api/production-units/settings
async function getSettings(req, res) {
  try {
    const r = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [req.restaurant_id]);
    const settings = (r.rows[0] && r.rows[0].settings) || {};
    res.json({ auto_kitchen_tickets: settings.auto_kitchen_tickets === true });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function updateSettings(req, res) {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE restaurants
          SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{auto_kitchen_tickets}', to_jsonb($2::boolean)),
              updated_at = now()
        WHERE id = $1`,
      [req.restaurant_id, parsed.data.auto_kitchen_tickets]
    );
    await recordAudit(client, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: "production_unit.settings_changed",
      entity_type: "restaurant",
      entity_id: req.restaurant_id,
      details: { auto_kitchen_tickets: parsed.data.auto_kitchen_tickets },
    });
    await client.query("COMMIT");
    res.json({ auto_kitchen_tickets: parsed.data.auto_kitchen_tickets });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

module.exports = { listUnits, createUnit, updateUnit, deleteUnit, resolveUnit, getSettings, updateSettings };
