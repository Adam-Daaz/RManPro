"use strict";

/**
 * Table reservations and service requests (phase 6 of the URY plan).
 *
 * A reservation is a booking on the book: guest, party size, time and an
 * optional table. The cashier moves its status; nothing is sent and no
 * reminder exists, which matches URY and the plan.
 *
 * A service request is a call from a table (waiter, bill, water, help). The
 * partial unique index in the database keeps one open request per table and
 * kind, so a second tap returns the open row instead of adding a duplicate.
 */

const { pool } = require("../db/pool");
const { systemPool } = require("../db/system-pool");
const { runWithTenant } = require("../db/tenant-context");
const { handleError } = require("../lib/http-error");
const config = require("../config");
const { insertOrderWithItems } = require("./orders");
const { isTenantArchived, tenantArchived } = require("../services/tenant-status");
const { sendEmail } = require("../services/email");
const { fanout } = require("../ws/fanout");

const REPORT_TIME_ZONE = config.reportTimeZone;
const RESERVATION_STATUSES = ["requested", "confirmed", "completed", "cancelled", "no_show"];
const OPEN_RESERVATION_STATUSES = ["requested", "confirmed"];
const SERVICE_KINDS = ["waiter", "bill", "water", "help"];
// A guest who has not arrived this long after the booking is a no-show.
const DEFAULT_GRACE_MINUTES = 20;

function todayInZone() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: REPORT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function validationError(res, message) {
  return res.status(400).json({ error: { code: "validation_error", message } });
}

async function branchIdFor(req) {
  const asked = req.query.branch_id || req.body?.branch_id || null;
  if (!asked) return null;
  const check = await pool.query(
    "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
    [asked, req.restaurant_id]
  );
  return check.rows.length > 0 ? asked : undefined;
}

async function tableBelongsTo(req, tableId) {
  const check = await pool.query(
    "SELECT 1 FROM tables WHERE id = $1 AND restaurant_id = $2",
    [tableId, req.restaurant_id]
  );
  return check.rows.length > 0;
}

/**
 * GET /api/reservations?date=&status=
 * The day is read in the restaurant time zone, like the daily reports.
 */
async function listReservations(req, res) {
  const date = req.query.date || todayInZone();
  if (!isIsoDate(date)) return validationError(res, "invalid date");
  const status = req.query.status || null;
  if (status && !RESERVATION_STATUSES.includes(status)) {
    return validationError(res, `status must be one of: ${RESERVATION_STATUSES.join(", ")}`);
  }
  const branchId = await branchIdFor(req);
  if (branchId === undefined) return validationError(res, "invalid branch for this restaurant");

  try {
    const params = [req.restaurant_id, date, status, branchId];
    const result = await pool.query(
      `SELECT r.id, r.branch_id, r.table_id, r.guest_name, r.guest_phone, r.guest_email,
              r.party_size, r.reserved_at, r.status, r.note, r.order_id,
              r.seated_at, r.created_at, t.table_number
         FROM table_reservations r
         LEFT JOIN tables t ON t.id = r.table_id
        WHERE r.restaurant_id = $1
          AND (r.reserved_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date = $2::date
          AND ($3::text IS NULL OR r.status = $3::text)
          AND ($4::uuid IS NULL OR r.branch_id = $4::uuid)
        ORDER BY r.reserved_at, r.guest_name`,
      params
    );
    const open = await pool.query(
      `SELECT COUNT(*)::int AS count
         FROM table_reservations
        WHERE restaurant_id = $1
          AND status = ANY($2::text[])
          AND (reserved_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date = $3::date`,
      [req.restaurant_id, OPEN_RESERVATION_STATUSES, date]
    );
    res.json({ date, reservations: result.rows, open_count: open.rows[0].count });
  } catch (err) {
    handleError(res, err, req);
  }
}

/** POST /api/reservations */
async function createReservation(req, res) {
  const {
    guest_name = "",
    guest_phone = null,
    guest_email = null,
    party_size,
    reserved_at,
    table_id = null,
    note = null,
  } = req.body || {};

  const name = String(guest_name).trim();
  if (!name) return validationError(res, "guest_name is required");
  const party = Number(party_size);
  if (!Number.isInteger(party) || party < 1 || party > 200) {
    return validationError(res, "party_size must be a whole number from 1 to 200");
  }
  const when = reserved_at ? new Date(reserved_at) : null;
  if (!when || Number.isNaN(when.getTime())) {
    return validationError(res, "reserved_at must be a valid date and time");
  }
  const branchId = await branchIdFor(req);
  if (branchId === undefined) return validationError(res, "invalid branch for this restaurant");
  if (table_id && !(await tableBelongsTo(req, table_id))) {
    return validationError(res, "table not found for this restaurant");
  }

  try {
    const result = await pool.query(
      `INSERT INTO table_reservations
         (restaurant_id, branch_id, table_id, guest_name, guest_phone, guest_email,
          party_size, reserved_at, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, branch_id, table_id, guest_name, guest_phone, guest_email, party_size,
                 reserved_at, status, note, order_id, created_at`,
      [
        req.restaurant_id,
        branchId,
        table_id,
        name,
        guest_phone ? String(guest_phone).trim() : null,
        guest_email ? String(guest_email).trim() : null,
        party,
        when.toISOString(),
        note ? String(note).trim() : null,
        req.user?.id || null,
      ]
    );
    res.status(201).json({ reservation: result.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

/** PATCH /api/reservations/:id — move the booking through its states. */
async function updateReservation(req, res) {
  const { status } = req.body || {};
  if (!status || !RESERVATION_STATUSES.includes(status)) {
    return validationError(res, `status must be one of: ${RESERVATION_STATUSES.join(", ")}`);
  }
  try {
    const result = await pool.query(
      `UPDATE table_reservations
          SET status = $1, updated_at = now()
        WHERE id = $2 AND restaurant_id = $3
        RETURNING id, table_id, guest_name, party_size, reserved_at, status, note`,
      [status, req.params.id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "reservation not found" } });
    }
    res.json({ reservation: result.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * POST /api/reservations/:id/seat
 *
 * One tap turns the booking into a real table: an empty dine-in order opens on
 * that table, the table becomes occupied and the booking remembers the order.
 * A second tap returns the same order, so a double click cannot open two bills.
 */
async function seatReservation(req, res) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT id, table_id, branch_id, party_size, guest_name, status, order_id, seated_at
         FROM table_reservations
        WHERE id = $1 AND restaurant_id = $2
        FOR UPDATE`,
      [req.params.id, req.restaurant_id]
    );
    if (found.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "reservation not found" } });
    }
    const reservation = found.rows[0];
    if (reservation.status === "cancelled" || reservation.status === "no_show") {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: { code: "invalid_status", message: "a closed booking cannot be seated" },
      });
    }
    if (reservation.order_id) {
      await client.query("COMMIT");
      return res.json({ reservation, order_id: reservation.order_id, duplicate: true });
    }
    if (!reservation.table_id) {
      await client.query("ROLLBACK");
      return validationError(res, "the booking has no table");
    }

    const { orderId } = await insertOrderWithItems(client, {
      restaurantId: req.restaurant_id,
      userId: req.user?.id || req.user?.sub || null,
      table_id: reservation.table_id,
      orderType: "dine_in",
      branch_id: reservation.branch_id || null,
      notes: `reservation ${reservation.id}`,
      items: [],
    });

    const updated = await client.query(
      `UPDATE table_reservations
          SET status = 'confirmed', seated_at = now(), order_id = $2, updated_at = now()
        WHERE id = $1 AND restaurant_id = $3
        RETURNING id, table_id, guest_name, party_size, reserved_at, status, seated_at, order_id`,
      [reservation.id, orderId, req.restaurant_id]
    );
    await client.query("COMMIT");
    res.status(201).json({ reservation: updated.rows[0], order_id: orderId, duplicate: false });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

/**
 * Background sweep: an unseated booking that passed the grace time is a
 * no-show. The grace comes from restaurants.settings, so each restaurant keeps
 * its own. Returns the number of bookings that changed.
 */
async function markNoShows() {
  // Scheduler path: list the restaurants with the system pool, then mark each
  // restaurant's bookings on the normal pool inside its tenant context.
  const restaurants = await systemPool.query("SELECT id, settings FROM restaurants");
  let changed = 0;
  for (const ro of restaurants.rows) {
    const digits = String((ro.settings || {}).reservation_grace_minutes ?? "").replace(/\D/g, "");
    const grace = digits ? Number(digits) : DEFAULT_GRACE_MINUTES;
    await runWithTenant(ro.id, async () => {
      const result = await pool.query(
        `UPDATE table_reservations
            SET status = 'no_show', updated_at = now()
          WHERE restaurant_id = $1
            AND status IN ('requested', 'confirmed')
            AND seated_at IS NULL
            AND reserved_at < now() - make_interval(mins => $2)`,
        [ro.id, grace]
      );
      changed += result.rowCount;
    });
  }
  return changed;
}

/**
 * Send email reminders for upcoming reservations. Returns the number sent.
 * Reminders are sent once per booking (reminder_sent flag).
 */
async function sendReservationReminders(now = new Date()) {
  const restaurants = await systemPool.query("SELECT id, settings FROM restaurants");
  let sentCount = 0;
  for (const ro of restaurants.rows) {
    const settings = ro.settings || {};
    const alerts = (settings.alerts || {});
    const reminderHours = Number(
      settings.reservation_reminder_hours ?? alerts.reservation_reminder_hours ?? 24
    );
    if (!Number.isFinite(reminderHours) || reminderHours <= 0) continue;
    const smtp = settings.smtp || {};
    const to = alerts.email || settings.email || null;
    if (!smtp.host) continue;

    await runWithTenant(ro.id, async () => {
      const rows = await pool.query(
        `SELECT id, guest_name, guest_phone, guest_email, party_size, reserved_at, table_id
           FROM table_reservations
          WHERE restaurant_id = $1
            AND status IN ('requested', 'confirmed')
            AND reminder_sent = FALSE
            AND reserved_at > $2
            AND reserved_at <= $2::timestamptz + make_interval(hours => $3)`,
        [ro.id, now.toISOString(), reminderHours]
      );
      for (const r of rows.rows) {
        // The guest gets the reminder when they left an email; otherwise the
        // restaurant's own alert inbox gets it.
        const recipient = r.guest_email || to;
        if (!recipient) continue;
        const mail = await sendEmail(smtp, {
          to: recipient,
          subject: `تذكير: حجز ${r.guest_name}`,
          text: `تذكير بحجز: ${r.guest_name}, ${r.party_size} أشخاص, ${new Date(r.reserved_at).toISOString()}`,
        });
        if (mail && mail.ok) {
          await pool.query(
            "UPDATE table_reservations SET reminder_sent = TRUE, reminder_sent_at = now() WHERE id = $1 AND restaurant_id = $2",
            [r.id, ro.id]
          );
          sentCount += 1;
        }
      }
    });
  }
  return sentCount;
}

/**
 * No-show report for the current tenant. Counts bookings and no-shows.
 */
async function noShowReport(req, res) {
  try {
    const from = req.query.from || req.query.date || null;
    const to = req.query.to || null;
    const branchId = await branchIdFor(req);
    if (branchId === undefined) return validationError(res, "invalid branch for this restaurant");
    const params = [req.restaurant_id];
    let where = "WHERE tr.restaurant_id = $1";
    if (from) { params.push(from); where += ` AND tr.reserved_at >= $${params.length}::timestamptz`; }
    if (to) { params.push(to); where += ` AND tr.reserved_at <= $${params.length}::timestamptz`; }
    if (branchId) { params.push(branchId); where += ` AND tr.branch_id = $${params.length}::uuid`; }

    const totals = await pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE tr.status = 'no_show')::int AS no_show
         FROM table_reservations tr ${where}`,
      params
    );
    const total = totals.rows[0].total;
    const noShow = totals.rows[0].no_show;
    const rate = total > 0 ? noShow / total : 0;

    const byDay = await pool.query(
      `SELECT to_char((tr.reserved_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date, 'YYYY-MM-DD') AS day,
              count(*)::int AS total,
              count(*) FILTER (WHERE tr.status = 'no_show')::int AS no_show
         FROM table_reservations tr ${where}
        GROUP BY 1 ORDER BY 1`,
      params
    );
    const byBranch = await pool.query(
      `SELECT tr.branch_id, b.name AS branch_name,
              count(*)::int AS total,
              count(*) FILTER (WHERE tr.status = 'no_show')::int AS no_show
         FROM table_reservations tr
         LEFT JOIN branches b ON b.id = tr.branch_id AND b.restaurant_id = tr.restaurant_id
         ${where}
        GROUP BY tr.branch_id, b.name ORDER BY b.name NULLS LAST, tr.branch_id`,
      params
    );

    res.json({
      total,
      count: total,
      no_show: noShow,
      no_show_count: noShow,
      rate,
      no_show_rate: rate,
      by_day: byDay.rows,
      by_branch: byBranch.rows,
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

/** DELETE /api/reservations/:id */
async function deleteReservation(req, res) {
  try {
    const result = await pool.query(
      "DELETE FROM table_reservations WHERE id = $1 AND restaurant_id = $2 RETURNING id",
      [req.params.id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "reservation not found" } });
    }
    res.json({ deleted: true });
  } catch (err) {
    handleError(res, err, req);
  }
}

/** GET /api/service-requests?status=open */
async function listServiceRequests(req, res) {
  const status = req.query.status || "open";
  if (!["open", "done", "cancelled", "all"].includes(status)) {
    return validationError(res, "status must be open, done, cancelled or all");
  }
  const branchId = await branchIdFor(req);
  if (branchId === undefined) return validationError(res, "invalid branch for this restaurant");

  try {
    const result = await pool.query(
      `SELECT s.id, s.branch_id, s.table_id, s.order_id, s.kind, s.status, s.note,
              s.created_at, s.closed_at, t.table_number,
              FLOOR(EXTRACT(EPOCH FROM (now() - s.created_at)) / 60)::int AS open_minutes
         FROM service_requests s
         JOIN tables t ON t.id = s.table_id
        WHERE s.restaurant_id = $1
          AND ($2::text = 'all' OR s.status = $2::text)
          AND ($3::uuid IS NULL OR s.branch_id = $3::uuid)
        ORDER BY s.created_at`,
      [req.restaurant_id, status, branchId]
    );
    res.json({ status, requests: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * POST /api/service-requests
 * A table tapping the same button twice while the request is open gets the
 * open row back (200, duplicate true) instead of a second row.
 */
// One event wakes every open KDS screen of the restaurant to reload its
// service-request panel. Broadcast is best-effort and never blocks the API.
function announceServiceRequest(restaurantId) {
  try {
    fanout.publish(`restaurant:${restaurantId}`, { type: "service:request", restaurant_id: restaurantId });
  } catch (e) {
    /* ignore */
  }
}

async function createServiceRequest(req, res) {
  const { table_id, kind, note = null, order_id = null } = req.body || {};
  if (!SERVICE_KINDS.includes(kind)) {
    return validationError(res, `kind must be one of: ${SERVICE_KINDS.join(", ")}`);
  }
  const branchId = await branchIdFor(req);
  if (branchId === undefined) return validationError(res, "invalid branch for this restaurant");
  if (!table_id) return validationError(res, "table_id is required");
  if (!(await tableBelongsTo(req, table_id))) {
    return validationError(res, "table not found for this restaurant");
  }

  try {
    const inserted = await pool.query(
      `INSERT INTO service_requests
         (restaurant_id, branch_id, table_id, order_id, kind, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (restaurant_id, table_id, kind) WHERE status = 'open' DO NOTHING
       RETURNING id, table_id, order_id, kind, status, note, created_at`,
      [
        req.restaurant_id,
        branchId,
        table_id,
        order_id,
        kind,
        note ? String(note).trim() : null,
        req.user?.id || null,
      ]
    );
    if (inserted.rows.length > 0) {
      announceServiceRequest(req.restaurant_id);
      return res.status(201).json({ request: inserted.rows[0], duplicate: false });
    }
    const existing = await pool.query(
      `SELECT id, table_id, order_id, kind, status, note, created_at
         FROM service_requests
        WHERE restaurant_id = $1 AND table_id = $2 AND kind = $3 AND status = 'open'`,
      [req.restaurant_id, table_id, kind]
    );
    res.json({ request: existing.rows[0] || null, duplicate: true });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * POST /api/service-requests/public — guest self-order service call (no auth).
 * Resolves the restaurant from the table (or body) like the public order path.
 */
async function createPublicServiceRequest(req, res) {
  const { table_id, kind, restaurant_id } = req.body || {};
  if (!SERVICE_KINDS.includes(kind)) {
    return validationError(res, `kind must be one of: ${SERVICE_KINDS.join(", ")}`);
  }
  if (!table_id && !restaurant_id) {
    return validationError(res, "table_id or restaurant_id is required");
  }
  let rid = restaurant_id;
  if (table_id) {
    const t = await systemPool.query("SELECT restaurant_id FROM tables WHERE id = $1", [table_id]);
    if (t.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "table not found" } });
    }
    rid = t.rows[0].restaurant_id;
  }
  if (!rid) {
    return validationError(res, "restaurant could not be resolved");
  }
  if (await isTenantArchived(rid)) {
    return tenantArchived(res);
  }
  await runWithTenant(rid, async () => {
    req.restaurant_id = rid;
    await createServiceRequest(req, res);
  });
}

/** PATCH /api/service-requests/:id — close it as done or cancelled. */
async function closeServiceRequest(req, res) {
  const { status = "done" } = req.body || {};
  if (!["done", "cancelled"].includes(status)) {
    return validationError(res, "status must be done or cancelled");
  }
  try {
    const result = await pool.query(
      `UPDATE service_requests
          SET status = $1, closed_at = now(), closed_by = $2
        WHERE id = $3 AND restaurant_id = $4 AND status = 'open'
        RETURNING id, table_id, kind, status, closed_at`,
      [status, req.user?.id || null, req.params.id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({
        error: { code: "not_found", message: "open service request not found" },
      });
    }
    announceServiceRequest(req.restaurant_id);
    res.json({ request: result.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

module.exports = {
  listReservations,
  createReservation,
  updateReservation,
  seatReservation,
  markNoShows,
  deleteReservation,
  listServiceRequests,
  createServiceRequest,
  sendReservationReminders,
  runReservationReminders: sendReservationReminders,
  remindReservations: sendReservationReminders,
  noShowReport,
  noShowReportHandler: noShowReport,
  createPublicServiceRequest,
  closeServiceRequest,
  RESERVATION_STATUSES,
  SERVICE_KINDS,
};
