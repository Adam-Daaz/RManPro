-- Staff availability windows for scheduling optimization (P21).
-- Shape: { "mon": [{"start":"09:00","end":"17:00"}], ... } (lowercase day keys).
ALTER TABLE staff ADD COLUMN IF NOT EXISTS availability JSONB;
