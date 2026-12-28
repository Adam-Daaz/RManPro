"use strict";

/**
 * One kitchen ticket per production unit.
 *
 * An order with a pizza and a juice becomes two tickets: the pizza goes to the
 * kitchen printer and the juice to the bar printer, each carrying only its own
 * lines. Call it inside the transaction that wrote the lines, so an order never
 * commits without its tickets (or the other way round).
 *
 * It does nothing unless the restaurant turned on `auto_kitchen_tickets`: before
 * this feature nothing printed tickets by itself, and switching that on for a
 * running restaurant without asking would change its kitchen overnight.
 */
async function enqueueKitchenTickets(client, { restaurantId, orderId, orderItemIds = null, isAddition = false, isCancellation = false, is_cancel = false, cancelled = false }) {
  const cancellation = Boolean(isCancellation || is_cancel || cancelled);
  const setting = await client.query("SELECT settings FROM restaurants WHERE id = $1", [restaurantId]);
  const settings = (setting.rows[0] && setting.rows[0].settings) || {};
  if (settings.auto_kitchen_tickets !== true) return { created: [] };

  const head = await client.query(
    `SELECT o.order_number, o.order_type, o.notes, o.delivery_address, o.created_at,
            t.table_number, c.name AS customer_name, r.name AS restaurant_name
       FROM orders o
       LEFT JOIN tables t ON t.id = o.table_id
       LEFT JOIN customers c ON c.id = o.customer_id
       LEFT JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.id = $1 AND o.restaurant_id = $2`,
    [orderId, restaurantId]
  );
  if (head.rows.length === 0) return { created: [] };
  const order = head.rows[0];

  const lines = await client.query(
    `SELECT oi.id, oi.name_snapshot, oi.qty, oi.notes, oi.sort_order, oi.created_at,
            oi.production_unit_id,
            pu.name AS unit_name, pu.station_kind, pu.printer_key, pu.print_enabled,
            cat.station AS legacy_station,
            COALESCE((
              SELECT json_agg(oim.name_snapshot ORDER BY oim.created_at)
                FROM order_item_modifiers oim
               WHERE oim.order_item_id = oi.id
            ), '[]'::json) AS modifiers
       FROM order_items oi
       LEFT JOIN production_units pu ON pu.id = oi.production_unit_id
       LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
       LEFT JOIN categories cat ON cat.id = mi.category_id
      WHERE oi.order_id = $1 AND oi.restaurant_id = $2
        AND (($4::boolean IS TRUE AND oi.status = 'cancelled') OR ($4::boolean IS NOT TRUE AND oi.status <> 'cancelled'))
        AND ($3::uuid[] IS NULL OR oi.id = ANY($3::uuid[]))
      ORDER BY oi.sort_order, oi.created_at`,
    [orderId, restaurantId, orderItemIds, cancellation]
  );

  // Lines with no unit (a restaurant made after the migration, or a deleted
  // unit) still reach a printer: they fall back to the category's old station.
  const groups = new Map();
  for (const line of lines.rows) {
    const hasUnit = Boolean(line.production_unit_id);
    if (hasUnit && !line.print_enabled) continue;
    const kind = hasUnit ? line.station_kind : line.legacy_station || "kitchen";
    if (!hasUnit && kind === "cashier") continue;
    const key = hasUnit ? line.production_unit_id : `legacy:${kind}`;
    if (!groups.has(key)) {
      groups.set(key, {
        unitId: hasUnit ? line.production_unit_id : null,
        unitName: hasUnit ? line.unit_name : null,
        station: kind,
        printerKey: hasUnit ? line.printer_key : null,
        items: [],
      });
    }
    groups.get(key).items.push({
      name: line.name_snapshot,
      qty: Number(line.qty),
      notes: line.notes || undefined,
      modifiers: line.modifiers,
    });
  }

  const created = [];
  for (const group of groups.values()) {
    if (!isAddition && !cancellation) {
      // A full ticket for this order and unit already exists (retry, replayed
      // offline sale): do not print the kitchen a second copy.
      const dup = await client.query(
        `SELECT 1 FROM print_jobs
          WHERE order_id = $1 AND type = 'kitchen_ticket' AND status <> 'cancelled'
            AND production_unit_id IS NOT DISTINCT FROM $2::uuid
            AND ($2::uuid IS NOT NULL OR station = $3)
            AND restaurant_id = $4
            AND COALESCE(payload->>'is_addition', 'false') = 'false'
          LIMIT 1`,
        [orderId, group.unitId, group.station, restaurantId]
      );
      if (dup.rows.length > 0) continue;
    }
    const payload = {
      restaurant_name: order.restaurant_name,
      order_number: order.order_number,
      order_type: order.order_type,
      table_number: order.table_number,
      customer_name: order.customer_name || undefined,
      delivery_address: order.order_type === "delivery" ? order.delivery_address || undefined : undefined,
      created_at: order.created_at,
      unit_name: group.unitName || undefined,
      is_addition: isAddition && !cancellation,
      is_cancellation: cancellation,
      is_cancelled: cancellation,
      cancelled: cancellation,
      items: group.items,
      notes: order.notes || undefined,
    };
    const ins = await client.query(
      `INSERT INTO print_jobs (restaurant_id, type, station, order_id, payload, status, production_unit_id, printer_key)
       VALUES ($1, 'kitchen_ticket', $2, $3, $4::jsonb, 'queued', $5, $6)
       RETURNING id`,
      [restaurantId, group.station, orderId, JSON.stringify(payload), group.unitId, group.printerKey]
    );
    created.push(ins.rows[0].id);
  }
  return { created };
}

module.exports = { enqueueKitchenTickets };
