-- Up Migration
-- The front blocks are stalls; the back blocks are divided by row.
-- Preserve seat identifiers, existing prices and reservations.
UPDATE seats SET category = CASE
  WHEN section IN ('D', 'E') THEN 'classic'
  WHEN row_label IN ('I', 'J') THEN 'recliner'
  WHEN row_label IN ('E', 'F', 'G', 'H') THEN 'premium'
  ELSE 'prime' END
WHERE event_id = '00000000-0000-4000-8000-000000000001';

-- Down Migration
UPDATE seats SET category = CASE section
  WHEN 'A' THEN 'recliner' WHEN 'B' THEN 'premium'
  WHEN 'C' THEN 'prime' ELSE 'classic' END
WHERE event_id = '00000000-0000-4000-8000-000000000001';
