"use strict";

const { pool } = require("../db/pool");
const ws = require("../ws/server");

const VALID_STATUSES = ["out_for_delivery", "delivered", "failed", "cancelled"];
// Cancelling is a commercial decision, so drivers cannot report it.
const DRIVER_STATUSES = ["out_for_delivery", "delivered", "failed"];

async function listDeliveryOrders(req, res) {
  const { status, date } = req.query;
  const params = [req.restaurant_id];
  let where = "WHERE o.restaurant_id = $1 AND o.order_type = 'delivery'";
  if (status) {
    params.push(status);
    where += ` AND o.status = $${params.length}`;
  }
  if (date) {
    params.push(date);
    where += ` AND o.created_at::date = $${params.length}::date`;
  }
  try {
    const result = await pool.query(
      `SELECT o.id, o.order_number, o.status, o.payment_status, o.delivery_address,
              o.delivery_fee, o.grand_total, o.driver_id, s.name AS driver_name,
              o.created_at, c.name AS customer_name, c.phone AS customer_phone
         FROM orders o
         LEFT JOIN staff s ON s.id = o.driver_id
         LEFT JOIN customers c ON c.id = o.customer_id
         ${where}
         ORDER BY o.created_at DESC
         LIMIT 200`,
      params
    );
    res.json({ orders: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function getDeliveryOrder(req, res) {
  const { id } = req.params;
  try {
    const result = await pool.query(
      `SELECT o.*, s.name AS driver_name, s.phone AS driver_phone,
              c.name AS customer_name, c.phone AS customer_phone
         FROM orders o
         LEFT JOIN staff s ON s.id = o.driver_id
         LEFT JOIN customers c ON c.id = o.customer_id
        WHERE o.id = $1 AND o.restaurant_id = $2 AND o.order_type = 'delivery'`,
      [id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "delivery order not found" } });
    }
    res.json({ order: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function listDrivers(req, res) {
  try {
    const result = await pool.query(
      `SELECT s.id, s.name, s.phone, s.is_active,
              COUNT(o.id) FILTER (WHERE o.status IN ('out_for_delivery'))::int AS active_deliveries
         FROM staff s
         LEFT JOIN orders o ON o.driver_id = s.id AND o.status = 'out_for_delivery'
        WHERE s.restaurant_id = $1 AND s.role = 'driver' AND s.is_active = TRUE
        GROUP BY s.id
        ORDER BY s.name`,
      [req.restaurant_id]
    );
    const drivers = result.rows.map((r) => ({
      ...r,
      status: r.active_deliveries > 0 ? "busy" : "available",
    }));
    res.json({ drivers });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function assignDriver(req, res) {
  const { id } = req.params;
  const { driver_id } = req.body || {};
  if (!driver_id) {
    return res.status(400).json({ error: { code: "validation_error", message: "driver_id is required" } });
  }
  try {
    const driverCheck = await pool.query(
      "SELECT id FROM staff WHERE id = $1 AND restaurant_id = $2 AND role = 'driver' AND is_active = TRUE",
      [driver_id, req.restaurant_id]
    );
    if (driverCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "driver not found" } });
    }
    const result = await pool.query(
      `UPDATE orders SET driver_id = $1, updated_at = now()
        WHERE id = $2 AND restaurant_id = $3 AND order_type = 'delivery'
        RETURNING id, driver_id`,
      [driver_id, id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "delivery order not found" } });
    }
    // Dispatch and the driver's phone both listen on the restaurant room, so a
    // reassignment moves the delivery on both screens at once.
    ws.broadcastToRoom(`restaurant:${req.restaurant_id}`, {
      type: "delivery.updated",
      action: "assigned",
      order_id: result.rows[0].id,
      driver_id: result.rows[0].driver_id,
    });
    res.json({ order: result.rows[0], message: "driver assigned" });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function updateDeliveryStatus(req, res) {
  const { id } = req.params;
  const { status } = req.body || {};
  if (!VALID_STATUSES.includes(status)) {
    return res.status(400).json({
      error: { code: "validation_error", message: `status must be one of: ${VALID_STATUSES.join(", ")}` },
    });
  }
  const isDriver = req.user.role === "driver";
  if (isDriver && !DRIVER_STATUSES.includes(status)) {
    return res.status(403).json({
      error: { code: "forbidden", message: "drivers cannot set this delivery status" },
    });
  }

  // Drivers may only move deliveries assigned to them; dispatch roles may move any.
  const params = [status, id, req.restaurant_id];
  let driverFilter = "";
  if (isDriver) {
    params.push(req.user.sub);
    driverFilter = " AND driver_id = $4";
  }
  try {
    const result = await pool.query(
      `UPDATE orders SET status = $1, updated_at = now()
        WHERE id = $2 AND restaurant_id = $3 AND order_type = 'delivery'${driverFilter}
        RETURNING id, status`,
      params
    );
    if (result.rows.length === 0) {
      if (isDriver) {
        return res.status(403).json({
          error: { code: "forbidden", message: "delivery is not assigned to you" },
        });
      }
      return res.status(404).json({ error: { code: "not_found", message: "delivery order not found" } });
    }
    ws.broadcastToRoom(`restaurant:${req.restaurant_id}`, {
      type: "delivery.updated",
      action: "status",
      order_id: result.rows[0].id,
      status: result.rows[0].status,
      by: req.user.role,
    });
    res.json({ order: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function myDeliveryOrders(req, res) {
  const driverId = req.user.sub;
  try {
    const result = await pool.query(
      `SELECT o.id, o.order_number, o.status, o.payment_status, o.delivery_address,
              o.delivery_fee, o.grand_total, o.created_at, c.name AS customer_name, c.phone AS customer_phone
         FROM orders o
         LEFT JOIN customers c ON c.id = o.customer_id
        WHERE o.restaurant_id = $1 AND o.order_type = 'delivery' AND o.driver_id = $2
        ORDER BY o.created_at DESC
        LIMIT 100`,
      [req.restaurant_id, driverId]
    );
    res.json({ orders: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

module.exports = {
  listDeliveryOrders,
  getDeliveryOrder,
  listDrivers,
  assignDriver,
  updateDeliveryStatus,
  myDeliveryOrders,
};