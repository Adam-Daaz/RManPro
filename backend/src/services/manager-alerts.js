"use strict";

/**
 * Atlas phase 7 — manager alerts.
 *
 * One sweep looks at the five things a manager must not learn late: a ticket
 * stuck in the kitchen, a table call left open, cash short at a shift close,
 * stock under its minimum, and an open margin alert. Every hit becomes one line
 * in one email for its kind.
 *
 * `alert_log` is the cooldown: the same kind and subject is not mailed again
 * inside `cooldown_minutes`, so a slow kitchen sends one reminder, not sixty.
 * Mail is the only channel today; the log leaves room for Telegram later.
 *
 * Every failure is swallowed: a mail problem must never fail a sale or a shift.
 */

const { pool } = require("../db/pool");
const { systemPool } = require("../db/system-pool");
const { runWithTenant } = require("../db/tenant-context");
const { sendEmail } = require("./email");
const { sendMessage: sendTelegram } = require("./telegram");

const KINDS = ["late_ticket", "service_request", "cash_short", "low_stock", "margin"];
const DEFAULT_COOLDOWN_MINUTES = 60;
const MIN_COOLDOWN_MINUTES = 5;
const MAX_COOLDOWN_MINUTES = 24 * 60;

function clampCooldown(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_COOLDOWN_MINUTES;
  return Math.min(MAX_COOLDOWN_MINUTES, Math.max(MIN_COOLDOWN_MINUTES, Math.round(n)));
}

function configFor(settings) {
  const s = settings || {};
  const alerts = s.alerts || {};
  return {
    email: alerts.email || "",
    enabled: alerts.enabled !== false,
    smtp: s.smtp || {},
    telegramChatId: alerts.telegram_chat_id || alerts.telegramChatId || "",
    telegramBotToken: alerts.telegram_bot_token || alerts.telegramBotToken || "",
    triggers: {
      late_ticket: alerts.overdue !== false,
      service_request: alerts.service_request !== false,
      cash_short: alerts.cash_short !== false,
      low_stock: alerts.low_stock !== false,
      margin: alerts.margin !== false,
    },
    overdueMinutes: Number(alerts.overdue_minutes) || 20,
    cashShortAmount: Number(
      alerts.cash_short_amount ?? alerts.cash_short_threshold ?? alerts.cash_short_threshold_amount ?? 0
    ) || 0,
    cashShortPct: Number(
      alerts.cash_short_pct ?? alerts.cash_short_percent ?? alerts.cash_short_threshold_pct ?? alerts.cash_short_threshold_percent ?? 0
    ) || 0,
    serviceRequestMinutes: Number(alerts.service_request_minutes) || 10,
    cooldownMinutes: clampCooldown(alerts.cooldown_minutes),
  };
}

const SUBJECTS = {
  late_ticket: "طلبات متأخرة في المطبخ",
  service_request: "طلبات خدمة مفتوحة",
  cash_short: "فرق نقدي عند إغلاق الوردية",
  low_stock: "أصناف تحت الحد الأدنى",
  margin: "هوامش تحت المستهدف",
};

function money(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2) : "0.00";
}

// Every candidate carries the key that the cooldown is built on.
async function collectCandidates(restaurantId, cfg) {
  const items = [];

  if (cfg.triggers.late_ticket) {
    const res = await pool.query(
      `SELECT id, order_number, order_type,
              FLOOR(EXTRACT(EPOCH FROM (now() - created_at)) / 60)::int AS minutes
         FROM orders
        WHERE restaurant_id = $1
          AND status IN ('pending', 'confirmed', 'preparing')
          AND overdue_notified_at IS NULL
          AND created_at < now() - make_interval(mins => $2::int)
        ORDER BY created_at
        LIMIT 50`,
      [restaurantId, cfg.overdueMinutes]
    );
    for (const row of res.rows) {
      items.push({
        kind: "late_ticket",
        key: row.id,
        line: `طلب ${row.order_number || String(row.id).slice(0, 8)} — ${row.order_type} — منتظر ${row.minutes} دقيقة`,
      });
    }
  }

  if (cfg.triggers.service_request) {
    const res = await pool.query(
      `SELECT s.id, s.kind, t.table_number,
              FLOOR(EXTRACT(EPOCH FROM (now() - s.created_at)) / 60)::int AS minutes
         FROM service_requests s
         JOIN tables t ON t.id = s.table_id
        WHERE s.restaurant_id = $1
          AND s.status = 'open'
          AND s.created_at < now() - make_interval(mins => $2::int)
        ORDER BY s.created_at
        LIMIT 50`,
      [restaurantId, cfg.serviceRequestMinutes]
    );
    for (const row of res.rows) {
      items.push({
        kind: "service_request",
        key: row.id,
        line: `طاولة ${row.table_number} — ${row.kind} — مفتوح ${row.minutes} دقيقة`,
      });
    }
  }

  if (cfg.triggers.cash_short) {
    const res = await pool.query(
      `SELECT id, COALESCE(difference, counted_cash - expected_cash) AS difference,
              expected_cash, closed_at
         FROM shifts
        WHERE restaurant_id = $1
          AND status = 'closed'
          AND closed_at > now() - interval '2 days'
          AND ABS(COALESCE(difference, counted_cash - expected_cash)) > 0.01
        ORDER BY closed_at DESC
        LIMIT 50`,
      [restaurantId]
    );
    for (const row of res.rows) {
      const diff = Number(row.difference || 0);
      const expected = Number(row.expected_cash || 0);
      const absDiff = Math.abs(diff);
      const pct = expected !== 0 ? (absDiff / Math.abs(expected)) * 100 : 100;
      const exceeds =
        (cfg.cashShortAmount <= 0 && cfg.cashShortPct <= 0) ||
        (cfg.cashShortAmount > 0 && absDiff >= cfg.cashShortAmount) ||
        (cfg.cashShortPct > 0 && pct >= cfg.cashShortPct);
      if (!exceeds) continue;
      items.push({
        kind: "cash_short",
        key: row.id,
        line: `وردية ${String(row.id).slice(0, 8)} — الفرق ${money(row.difference)}`,
      });
    }
  }

  if (cfg.triggers.low_stock) {
    const res = await pool.query(
      `SELECT i.id, i.name, s.quantity, s.min_quantity
         FROM inventory_stock s
         JOIN inventory_items i ON i.id = s.inventory_item_id
        WHERE s.restaurant_id = $1
          AND COALESCE(s.min_quantity, 0) > 0
          AND s.quantity < s.min_quantity
        ORDER BY i.name
        LIMIT 50`,
      [restaurantId]
    );
    for (const row of res.rows) {
      items.push({
        kind: "low_stock",
        key: row.id,
        line: `${row.name} — ${money(row.quantity)} / الحد ${money(row.min_quantity)}`,
      });
    }
  }

  if (cfg.triggers.margin) {
    const res = await pool.query(
      `SELECT a.id, COALESCE(m.name, '—') AS name,
              a.margin_pct, a.target_pct, a.suggested_price
         FROM margin_alerts a
         LEFT JOIN menu_items m ON m.id = a.menu_item_id
        WHERE a.restaurant_id = $1 AND a.status = 'open'
        ORDER BY a.margin_pct
        LIMIT 50`,
      [restaurantId]
    );
    for (const row of res.rows) {
      items.push({
        kind: "margin",
        key: row.id,
        line: `${row.name} — ${Number(row.margin_pct).toFixed(1)}% / المستهدف ${Number(row.target_pct).toFixed(1)}% — اقتراح ${money(row.suggested_price)}`,
      });
    }
  }

  return items;
}

async function coolingDown(restaurantId, item, cooldownMinutes) {
  const res = await pool.query(
    `SELECT 1 FROM alert_log
      WHERE restaurant_id = $1 AND kind = $2 AND subject_key = $3
        AND sent_at > now() - make_interval(mins => $4::int)
      LIMIT 1`,
    [restaurantId, item.kind, item.key, cooldownMinutes]
  );
  return res.rows.length > 0;
}

/**
 * One sweep for one restaurant (or all when restaurantId is undefined).
 * Returns { restaurants, sent, skipped } and never throws.
 */
async function runAlertSweep(restaurantId) {
  const result = { restaurants: 0, sent: 0, skipped: 0 };
  let restaurants;
  try {
    // Scheduler path: list restaurants with the system pool. The per-tenant
    // work below runs on the normal pool inside that restaurant's context.
    restaurants = restaurantId
      ? await systemPool.query("SELECT id, name, settings FROM restaurants WHERE id = $1", [restaurantId])
      : await systemPool.query("SELECT id, name, settings FROM restaurants");
  } catch (err) {
    return { ...result, error: err.message };
  }

  for (const restaurant of restaurants.rows) {
    await runWithTenant(restaurant.id, () => sweepRestaurant(restaurant, result));
  }

  return result;
}

async function sweepRestaurant(restaurant, result) {
  const cfg = configFor(restaurant.settings);
  const hasEmail = Boolean(cfg.email) && Boolean(cfg.smtp && cfg.smtp.host);
  const hasTelegram = Boolean(cfg.telegramChatId) && Boolean(cfg.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN);
  if (!cfg.enabled || (!hasEmail && !hasTelegram)) return;
  result.restaurants += 1;

  let candidates;
  try {
    candidates = await collectCandidates(restaurant.id, cfg);
  } catch (err) {
    result.error = err.message;
    return;
  }

  // Group due alerts by kind: one email per kind, not one per order.
  const due = new Map();
  for (const item of candidates) {
    // Low stock already has its own email after a sale with a six-hour
    // throttle (services/alerts.js); the sweep waits the same six hours so
    // the owner never gets the same shelf twice.
    const cooldown = item.kind === "low_stock" ? Math.max(cfg.cooldownMinutes, 360) : cfg.cooldownMinutes;
    if (await coolingDown(restaurant.id, item, cooldown)) {
      result.skipped += 1;
      continue;
    }
    if (!due.has(item.kind)) due.set(item.kind, []);
    due.get(item.kind).push(item);
  }

  for (const [kind, items] of due) {
    const text =
      `${SUBJECTS[kind]}:\n\n` +
      items.map((item) => `- ${item.line}`).join("\n") +
      "\n\nافتح لوحة التحكم للمتابعة.\n";
    const subject = `${SUBJECTS[kind]} (${items.length}) — ${restaurant.name || "RMan"}`;
    let sentAny = false;

    if (hasEmail) {
      let mail;
      try {
        mail = await sendEmail(cfg.smtp, { to: cfg.email, subject, text });
      } catch (err) {
        result.error = err.message;
        mail = null;
      }
      if (mail && mail.ok === true) {
        sentAny = true;
        await pool
          .query(
            `INSERT INTO alert_log (restaurant_id, kind, subject_key, channel, detail)
             SELECT $1, $2, key, 'mail', NULL
               FROM unnest($3::text[]) AS key`,
            [restaurant.id, kind, items.map((item) => item.key)]
          )
          .catch(() => {});
      } else if (!sentAny) {
        result.error = (mail && mail.reason) || "smtp failed";
      }
    }

    if (hasTelegram) {
      const tg = await sendTelegram(cfg.telegramChatId, text, {
        botToken: cfg.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN,
      });
      if (tg.ok) {
        sentAny = true;
        await pool
          .query(
            `INSERT INTO alert_log (restaurant_id, kind, subject_key, channel, detail)
             SELECT $1, $2, key, 'telegram', NULL
               FROM unnest($3::text[]) AS key`,
            [restaurant.id, kind, items.map((item) => item.key)]
          )
          .catch(() => {});
      } else if (!sentAny) {
        result.error = tg.reason;
      }
    }

    if (sentAny) {
      result.sent += items.length;
    }
  }
}

module.exports = { runAlertSweep, configFor, clampCooldown, KINDS };
