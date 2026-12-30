-- Login lockout lookup: counts failed attempts for one phone + IP since the
-- later of the last success and 15 minutes ago. This index serves that range.
CREATE INDEX IF NOT EXISTS idx_login_attempts_phone_ip_created
  ON public.login_attempts (phone, ip, created_at DESC);
