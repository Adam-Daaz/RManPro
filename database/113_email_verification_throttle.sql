-- Signup email verification: track when the last mail was sent and how many
-- resends were used in one day, so the resend throttle no longer depends on
-- the token expiry time.
ALTER TABLE staff
  ADD COLUMN IF NOT EXISTS verification_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS verification_resend_day DATE,
  ADD COLUMN IF NOT EXISTS verification_resend_count INTEGER NOT NULL DEFAULT 0;
