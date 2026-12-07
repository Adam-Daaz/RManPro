-- M13: scheduled report delivery via email (SMTP settings in restaurants.settings)
CREATE TABLE IF NOT EXISTS email_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  recipient_email TEXT NOT NULL,
  report TEXT NOT NULL DEFAULT 'sales',
  period TEXT NOT NULL DEFAULT 'day',
  hour_utc INTEGER NOT NULL DEFAULT 8,
  enabled BOOLEAN NOT NULL DEFAULT true,
  last_sent_at TIMESTAMPTZ,
  next_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT email_schedules_report_check CHECK (report IN ('sales','top-items','payment-breakdown','reconciliation','orders')),
  CONSTRAINT email_schedules_period_check CHECK (period IN ('day','week','month')),
  CONSTRAINT email_schedules_hour_check CHECK (hour_utc >= 0 AND hour_utc <= 23)
);

CREATE INDEX IF NOT EXISTS idx_email_schedules_restaurant ON email_schedules (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_email_schedules_due ON email_schedules (enabled, next_run_at);