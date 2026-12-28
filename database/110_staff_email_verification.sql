-- Staff email verification for SaaS self-serve signup (optional admin email).
ALTER TABLE staff
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS email_verification_token TEXT,
  ADD COLUMN IF NOT EXISTS email_verification_expires TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_staff_email_verification_token
  ON staff (email_verification_token)
  WHERE email_verification_token IS NOT NULL;
