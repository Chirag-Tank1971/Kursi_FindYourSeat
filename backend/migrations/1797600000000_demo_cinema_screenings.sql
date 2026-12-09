-- Up Migration
ALTER TABLE events ADD COLUMN demo_source_event_id uuid REFERENCES events(id);
ALTER TABLE events ADD COLUMN demo_cinema_place_id text;
CREATE UNIQUE INDEX demo_cinema_screening_unique ON events (demo_source_event_id, demo_cinema_place_id)
  WHERE demo_source_event_id IS NOT NULL;

-- Down Migration
DROP INDEX demo_cinema_screening_unique;
ALTER TABLE events DROP COLUMN demo_cinema_place_id;
ALTER TABLE events DROP COLUMN demo_source_event_id;
