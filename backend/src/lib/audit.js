"use strict";

/**
 * Append one audit row.
 *
 * Call it inside the same transaction as the action it describes: an action
 * that commits without its audit row is exactly the gap this table exists to
 * close. `db` is therefore a client inside a transaction, or the pool for
 * actions that have none.
 *
 * The actor is always the authenticated user, never a field from the request.
 */
async function recordAudit(db, { restaurant_id, user, action, entity_type, entity_id, details }) {
  await db.query(
    `INSERT INTO audit_log
       (restaurant_id, actor_id, actor_role, action, entity_type, entity_id, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      restaurant_id,
      user && user.sub ? user.sub : null,
      user && user.role ? user.role : null,
      action,
      entity_type,
      entity_id || null,
      JSON.stringify(details || {}),
    ]
  );
}

const AUDIT_ACTIONS = [
  "order.created",
  "order.status_changed",
  "order.recalled",
  "order.items_cancelled",
  "order.items_status_changed",
  "order_item.status_changed",
  "order_item.cancelled",
  "payment.captured",
  "shift.opened",
  "shift.closed",
  "discount.applied",
  "discount.removed",
  "refund.created",
  "refund.approved",
  "refund.rejected",
  "cash_movement.created",
  "menu_item.updated",
  "menu_item.deactivated",
  "menu_item.availability",
  "category.updated",
  "category.deactivated",
  "production_unit.created",
  "production_unit.updated",
  "production_unit.deactivated",
  "production_unit.deleted",
  "production_unit.settings_changed",
  "auth.impersonated",
  "tenant.exported",
  "tenant.provisioned",
  "tenant.archived",
  "tenant.restored",
  "tenant.quota_updated",
  "integration.key_created",
  "integration.key_rotated",
  "integration.key_revoked",
];

module.exports = { recordAudit, AUDIT_ACTIONS };
