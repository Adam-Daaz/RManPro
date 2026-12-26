"use strict";

const bcrypt = require("bcryptjs");
const z = require("zod");
const { systemPool } = require("../db/system-pool");
const { closeTenantSockets } = require("../ws/server");
const { recordAudit } = require("../lib/audit");

async function provisionTenant(req, res) {
  const secret = process.env.TENANT_PROVISION_SECRET;
  if (!secret || req.get("x-tenant-provision-secret") !== secret) {
    return res.status(401).json({ error: { code: "unauthorized", message: "invalid provision secret" } });
  }

  const { name, adminName, adminPhone, adminPassword, timezone, currency } = req.body || {};
  if (!name || !adminName || !adminPhone || !adminPassword) {
    return res.status(400).json({ error: { code: "validation_error", message: "missing required fields" } });
  }

  const client = await systemPool.connect();
  try {
    await client.query("BEGIN");
    const restaurant = await client.query(
      `INSERT INTO restaurants (name, phone, timezone, currency)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [name, adminPhone, timezone || "Asia/Riyadh", currency || "SAR"]
    );
    const restaurantId = restaurant.rows[0].id;

    const passwordHash = await bcrypt.hash(adminPassword, 10);
    const staff = await client.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, is_active)
       VALUES ($1, $2, $3, 'admin', $4, TRUE)
       RETURNING id`,
      [restaurantId, adminName, adminPhone, passwordHash]
    );

    await client.query("COMMIT");
    return res.status(201).json({
      restaurant_id: restaurantId,
      admin_id: staff.rows[0].id,
    });
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackErr) {
      /* ignore */
    }
    return res.status(500).json({ error: { code: "provision_failed", message: err.message } });
  } finally {
    client.release();
  }
}

async function archiveTenant(req, res) {
  const secret = process.env.TENANT_PROVISION_SECRET;
  if (!secret || req.get("x-tenant-provision-secret") !== secret) {
    return res.status(401).json({ error: { code: "unauthorized", message: "invalid provision secret" } });
  }
  const { id } = req.params;
  await systemPool.query("UPDATE restaurants SET archived_at = now() WHERE id = $1", [id]);
  // An archived restaurant loses its live sockets at once, not on reconnect.
  closeTenantSockets(id);
  return res.json({ archived: true, id });
}

async function restoreTenant(req, res) {
  const secret = process.env.TENANT_PROVISION_SECRET;
  if (!secret || req.get("x-tenant-provision-secret") !== secret) {
    return res.status(401).json({ error: { code: "unauthorized", message: "invalid provision secret" } });
  }
  const { id } = req.params;
  await systemPool.query("UPDATE restaurants SET archived_at = NULL WHERE id = $1", [id]);
  return res.json({ restored: true, id });
}

/**
 * GET /api/tenants/:id/export - platform operator only (see middleware).
 * Returns every row that belongs to the tenant, grouped by table, and writes
 * one audit row with the operator id.
 */
async function exportTenant(req, res) {
  const { id } = req.params;
  if (!z.guid().safeParse(id).success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid tenant id" } });
  }
  const operator = req.platformOperator;

  const restaurantResult = await systemPool.query("SELECT * FROM restaurants WHERE id = $1", [id]);
  if (restaurantResult.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "tenant not found" } });
  }

  const { rows: tableRows } = await systemPool.query(
    `SELECT c.table_name
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public'
        AND c.column_name = 'restaurant_id'
        AND t.table_type = 'BASE TABLE'
      ORDER BY c.table_name`
  );
  const tables = tableRows.map((r) => r.table_name).filter((t) => t !== "schema_migrations");
  const data = { restaurants: restaurantResult.rows };
  for (const table of tables) {
    const result = await systemPool.query(`SELECT * FROM "${table}" WHERE restaurant_id = $1`, [id]);
    data[table] = result.rows;
  }

  await recordAudit(systemPool, {
    restaurant_id: id,
    user: { role: "platform_operator" },
    action: "tenant.exported",
    entity_type: "tenant",
    entity_id: id,
    details: { platform_operator_id: operator.id, platform_operator_phone: operator.phone },
  });

  return res.json({ restaurant_id: id, tables: data });
}

module.exports = { provisionTenant, archiveTenant, restoreTenant, exportTenant };
