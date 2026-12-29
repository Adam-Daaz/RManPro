-- Allow the verification-mail failure alert in alert_log (cooldown shared with
-- the other alerts).
ALTER TABLE alert_log DROP CONSTRAINT IF EXISTS alert_log_kind_check;
ALTER TABLE alert_log ADD CONSTRAINT alert_log_kind_check CHECK (
    kind IN (
        'late_ticket', 'service_request', 'cash_short', 'low_stock', 'margin',
        'metrics_high_5xx_rate', 'metrics_high_p95_ms', 'metrics_frequent_429',
        'verification_mail_failed'
    )
);
