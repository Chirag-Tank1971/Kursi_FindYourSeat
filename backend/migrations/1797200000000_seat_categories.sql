-- Up Migration
ALTER TABLE seats ADD COLUMN category text NOT NULL DEFAULT 'classic'
  CHECK (category IN ('classic', 'prime', 'premium', 'recliner', 'wheelchair', 'companion'));

-- Classify the existing seeded hall without changing seat IDs, prices, or bookings.
UPDATE seats SET category = CASE section
  WHEN 'A' THEN 'recliner'
  WHEN 'B' THEN 'premium'
  WHEN 'C' THEN 'prime'
  ELSE 'classic' END
WHERE event_id = '00000000-0000-4000-8000-000000000001';

-- Down Migration
ALTER TABLE seats DROP COLUMN category;
