"use strict";

const bcrypt = require("bcryptjs");
const { systemPool } = require("../db/system-pool");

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

async function exportTenant(req, res) {
  const secret = process.env.TENANT_PROVISION_SECRET;
  if (!secret || req.get("x-tenant-provision-secret") !== secret) {
    return res.status(401).json({ error: { code: "unauthorized", message: "invalid provision secret" } });
  }
  const { id } = req.params;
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
  const data = {};
  const restaurantResult = await systemPool.query(`SELECT * FROM restaurants WHERE id = $1`, [id]);
  data.restaurants = restaurantResult.rows;
  for (const table of tables) {
    const result = await systemPool.query(`SELECT * FROM "${table}" WHERE restaurant_id = $1`, [id]);
    data[table] = result.rows;
  }
  return res.json({ restaurant_id: id, tables: data });
}

module.exports = { provisionTenant, archiveTenant, restoreTenant, exportTenant };
