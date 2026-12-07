-- ============================================================================
-- RMan — 24_print_retry_backoff.sql
-- Retry backoff for print jobs (printing/hardware stage).
--
-- The agent used to retry a failed ticket on every 3-second poll, so a printer
-- that was merely rebooting burned all five attempts in about fifteen seconds
-- and left a permanently failed ticket. next_attempt_at schedules the next try
-- (10s / 30s / 60s / 120s by attempt). NULL means "eligible now", so queued
-- rows and jobs created before this migration keep working unchanged.
-- ============================================================================

ALTER TABLE print_jobs ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;

-- The agent only looks for due retryable rows, so index just those.
CREATE INDEX IF NOT EXISTS idx_print_jobs_retry
    ON print_jobs (next_attempt_at)
    WHERE status IN ('queued', 'failed');
