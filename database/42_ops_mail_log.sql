-- One row per owner email that must not repeat.
-- The daily summary claims its row before sending, so a restart, a second
-- worker, or a clock retry cannot send the same day twice.
CREATE TABLE IF NOT EXISTS ops_mail_log (
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  kind text NOT NULL,
  day date NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, kind, day)
);
