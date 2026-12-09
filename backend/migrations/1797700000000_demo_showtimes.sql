-- Up Migration
DROP INDEX demo_cinema_screening_unique;
ALTER TABLE events ADD COLUMN demo_language text;
ALTER TABLE events ADD COLUMN demo_format text;
CREATE UNIQUE INDEX demo_cinema_showtime_unique ON events (demo_source_event_id, demo_cinema_place_id, starts_at, demo_language, demo_format) WHERE demo_source_event_id IS NOT NULL;

-- Down Migration
DROP INDEX demo_cinema_showtime_unique;
ALTER TABLE events DROP COLUMN demo_language;
ALTER TABLE events DROP COLUMN demo_format;
CREATE UNIQUE INDEX demo_cinema_screening_unique ON events (demo_source_event_id, demo_cinema_place_id) WHERE demo_source_event_id IS NOT NULL;
