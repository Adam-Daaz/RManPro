"use strict";

const { pool } = require("../db/pool");
const { withTransaction } = require("../db/tx");
const { badRequest, notFound } = require("../lib/http-error");
const { onDuplicate } = require("../lib/pg-errors");

const MANAGER_ROLES = ["manager", "admin"];
const COLUMNS = "t.id, t.table_number, t.capacity, t.area, t.status, t.is_active";
const OPEN = "('pending','confirmed','preparing','ready','served','out_for_delivery')";

/** GET /api/tables[?all=true] — الطاولات مع عدد الطلبات المفتوحة عليها (all للمدير: تشمل المعطّلة) */
async function listTables(req, res) {
  const includeInactive = req.query.all === "true" && MANAGER_ROLES.includes(req.user.role);
  const { rows } = await pool.query(
    `SELECT ${COLUMNS},
            (SELECT COUNT(*) FROM orders o WHERE o.table_id = t.id AND o.status IN ${OPEN})::int AS open_orders
       FROM tables t WHERE t.restaurant_id = $1 ${includeInactive ? "" : "AND t.is_active = true"}
      ORDER BY t.area NULLS LAST, t.table_number`,
    [req.restaurant_id]
  );
  res.json({ tables: rows });
}

/** GET /api/tables/:id — تفاصيل طاولة + طلباتها المفتوحة */
async function getTable(req, res) {
  const { rows } = await pool.query(`SELECT ${COLUMNS} FROM tables t WHERE t.id = $1 AND t.restaurant_id = $2`, [req.params.id, req.restaurant_id]);
  if (!rows[0]) throw notFound("table not found");
  const orders = await pool.query(
    `SELECT id, order_number, status, payment_status, grand_total, created_at FROM orders
      WHERE table_id = $1 AND status IN ${OPEN} ORDER BY created_at`,
    [req.params.id]
  );
  res.json({ table: rows[0], open_orders: orders.rows });
}

async function createTable(req, res) {
  const b = req.body;
  const { rows } = await onDuplicate(
    pool.query(
      `INSERT INTO tables (restaurant_id, table_number, capacity, area) VALUES ($1,$2,$3,$4)
       RETURNING id, table_number, capacity, area, status, is_active`,
      [req.restaurant_id, b.table_number, b.capacity, b.area ?? null]
    ),
    "a table with this number already exists"
  );
  res.status(201).json({ table: rows[0] });
}

async function updateTable(req, res) {
  const allowed = ["table_number", "capacity", "area", "is_active"];
  const keys = Object.keys(req.body).filter((k) => allowed.includes(k));
  if (!keys.length) throw badRequest("no fields to update");
  const { rows } = await onDuplicate(
    pool.query(
      `UPDATE tables SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(", ")} WHERE id = $1 AND restaurant_id = $2
       RETURNING id, table_number, capacity, area, status, is_active`,
      [req.params.id, req.restaurant_id, ...keys.map((k) => req.body[k])]
    ),
    "a table with this number already exists"
  );
  if (!rows[0]) throw notFound("table not found");
  res.json({ table: rows[0] });
}

/** PATCH /api/tables/:id/status — free | occupied | reserved | cleaning */
async function setTableStatus(req, res) {
  const { rows } = await pool.query(
    `UPDATE tables SET status = $3 WHERE id = $1 AND restaurant_id = $2 AND is_active
     RETURNING id, table_number, capacity, area, status, is_active`,
    [req.params.id, req.restaurant_id, req.body.status]
  );
  if (!rows[0]) throw notFound("table not found");
  res.json({ table: rows[0] });
}

// طاولة لها طلبات سابقة تُعطَّل فقط؛ وغير المستخدمة تُحذف. ولا حذف/تعطيل مع طلب مفتوح عليها.
async function deleteTable(req, res) {
  const out = await withTransaction(async (client) => {
    const { rows } = await client.query("SELECT id FROM tables WHERE id = $1 AND restaurant_id = $2 FOR UPDATE", [req.params.id, req.restaurant_id]);
    if (!rows[0]) throw notFound("table not found");
    const open = await client.query(`SELECT 1 FROM orders WHERE table_id = $1 AND status IN ${OPEN} LIMIT 1`, [req.params.id]);
    if (open.rows[0]) throw badRequest("the table has an open order: close or move it first");
    const any = await client.query("SELECT 1 FROM orders WHERE table_id = $1 LIMIT 1", [req.params.id]);
    if (any.rows[0]) {
      await client.query("UPDATE tables SET is_active = false, status = 'free' WHERE id = $1", [req.params.id]);
      return { deleted: false, deactivated: true };
    }
    await client.query("DELETE FROM tables WHERE id = $1", [req.params.id]);
    return { deleted: true, deactivated: false };
  });
  res.json(out);
}

module.exports = { listTables, getTable, createTable, updateTable, setTableStatus, deleteTable };
