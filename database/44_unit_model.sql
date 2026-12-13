-- ============================================================================
-- RMan — 44_unit_model.sql
-- Unit model: purchase vs usage conversion + canonical units.
-- Keep `unit` as the usage/stock unit. purchase_unit defaults to unit.
-- conversion_factor defaults to 1. Effective cost per usage unit = purchase price / conversion_factor.
-- ============================================================================

ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS purchase_unit TEXT,
  ADD COLUMN IF NOT EXISTS conversion_factor NUMERIC(12, 6) NOT NULL DEFAULT 1;

-- Backfill purchase_unit from unit where null.
UPDATE inventory_items SET purchase_unit = unit WHERE purchase_unit IS NULL;

-- Default for new rows.
ALTER TABLE inventory_items
  ALTER COLUMN purchase_unit SET DEFAULT 'pcs';

-- Guard: conversion_factor must be positive.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_inventory_items_conversion_factor'
  ) THEN
    ALTER TABLE inventory_items
      ADD CONSTRAINT chk_inventory_items_conversion_factor
      CHECK (conversion_factor > 0);
  END IF;
END $$;

-- purchase_unit must be an allowed unit.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_inventory_items_purchase_unit'
  ) THEN
    ALTER TABLE inventory_items
      ADD CONSTRAINT chk_inventory_items_purchase_unit
      CHECK (purchase_unit IN ('kg','g','l','ml','pcs'));
  END IF;
END $$;
