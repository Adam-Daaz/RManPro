-- Restaurant-level settings (SMTP, etc.)
ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}';