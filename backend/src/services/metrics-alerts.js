"use strict";

/**
 * Email delivery for per-tenant metric alerts.
 *
 * Each alert kind for a tenant is mailed at most once per cooldown window.
 * The cooldown lives in alert_log (kind = metrics_<kind>, subject_key = kind),
 * so it survives restarts and is shared by every instance. The mail goes to
 * the restaurant owner address from settings, and to platform ops when
 * PLATFORM_OPS_ALERT_EMAIL is set. Every failure is swallowed.
 */

const { pool } = require("../db/pool");
const { runWithTenant } = require("../db/tenant-context");
const { sendEmail } = require("./email");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LABELS = {
  high_5xx_rate: "ارتفاع نسبة أخطاء 5xx",
  high_p95_ms: "ارتفاع زمن الاستجابة p95",
  frequent_429: "كثرة الردود 429 (حد الطلبات)",
};

function cooldownMinutes() {
  const n = Number(process.env.METRICS_ALERT_COOLDOWN_MINUTES);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 60;
}

function platformOpsMail() {
  const to = (process.env.PLATFORM_OPS_ALERT_EMAIL || "").trim();
  const host = process.env.PLATFORM_OPS_SMTP_HOST || null;
  const smtp = {
    host,
    port: Number(process.env.PLATFORM_OPS_SMTP_PORT) || undefined,
    secure: process.env.PLATFORM_OPS_SMTP_SECURE === "true",
    user: process.env.PLATFORM_OPS_SMTP_USER || null,
    password: process.env.PLATFORM_OPS_SMTP_PASSWORD || null,
    from: process.env.PLATFORM_OPS_SMTP_FROM || undefined,
  };
  return { to, smtp };
}

function alertText(tenant, alert) {
  const label = LABELS[alert.kind] || alert.kind;
  return (
    `تنبيه مقاييس المستأجر: ${label}\n\n` +
    `المستأجر: ${tenant.name || alert.tenant_id} (${alert.tenant_id})\n` +
    `القيمة: ${alert.value}\n` +
    `الحد: ${alert.threshold}\n`
  );
}

async function dispatchMetricAlerts(alerts) {
  const list = (alerts || []).filter((a) => a && UUID_RE.test(a.tenant_id));
  if (list.length === 0) return { sent: 0, skipped: 0 };
  const cooldown = cooldownMinutes();
  const ops = platformOpsMail();
  let sent = 0;
  let skipped = 0;

  for (const alert of list) {
    const kind = `metrics_${alert.kind}`;
    try {
      const outcome = await runWithTenant(alert.tenant_id, async () => {
        const recent = await pool.query(
          `SELECT 1 FROM alert_log
            WHERE restaurant_id = $1 AND kind = $2 AND subject_key = $3
              AND sent_at > now() - make_interval(mins => $4::int)
            LIMIT 1`,
          [alert.tenant_id, kind, alert.kind, cooldown]
        );
        if (recent.rows.length > 0) return "cooldown";

        const found = await pool.query("SELECT name, settings FROM restaurants WHERE id = $1", [
          alert.tenant_id,
        ]);
        const row = found.rows[0] || {};
        const settings = row.settings || {};
        const tenant = { id: alert.tenant_id, name: row.name };
        const text = alertText(tenant, alert);
        const subject = `تنبيه مقاييس: ${LABELS[alert.kind] || alert.kind} — ${row.name || alert.tenant_id}`;

        await pool.query(
          `INSERT INTO alert_log (restaurant_id, kind, subject_key, channel, detail)
           VALUES ($1, $2, $3, 'mail', $4::jsonb)`,
          [
            alert.tenant_id,
            kind,
            alert.kind,
            JSON.stringify({ value: alert.value, threshold: alert.threshold }),
          ]
        );

        const ownerAlerts = settings.alerts || {};
        if (ownerAlerts.enabled !== false && ownerAlerts.email) {
          await sendEmail(settings.smtp || {}, { to: ownerAlerts.email, subject, text }).catch(
            () => {}
          );
        }
        if (ops.to) {
          await sendEmail(ops.smtp, { to: ops.to, subject, text }).catch(() => {});
        }
        return "logged";
      });
      if (outcome === "logged") sent += 1;
      else skipped += 1;
    } catch (err) {
      skipped += 1;
      console.warn(`metrics alert (${alert.tenant_id}/${alert.kind}): ${err.message}`);
    }
  }
  return { sent, skipped };
}

module.exports = { dispatchMetricAlerts };
