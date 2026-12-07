-- ============================================================================
-- RMan — 29_print_job_alerts.sql
--
-- The print agent writes print_jobs directly and has no WebSocket connection, so
-- the API must notice a job that exhausted its retries and tell the screens.
-- alerted_at marks the jobs already announced: without it every poll would
-- re-broadcast the same failure, and clearing it on a manual retry lets a new
-- failure alert again.
-- ============================================================================

ALTER TABLE print_jobs ADD COLUMN IF NOT EXISTS alerted_at TIMESTAMPTZ;

-- The alert worker only looks at non-announced failures; keep that scan tiny.
CREATE INDEX IF NOT EXISTS idx_print_jobs_unannounced_failed
    ON print_jobs (restaurant_id)
    WHERE status = 'failed' AND alerted_at IS NULL;
