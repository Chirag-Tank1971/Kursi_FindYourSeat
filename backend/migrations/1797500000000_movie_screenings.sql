-- Up Migration
ALTER TABLE events ADD COLUMN tmdb_movie_id integer UNIQUE;
ALTER TABLE events ADD COLUMN movie_poster_path text;
ALTER TABLE events ADD COLUMN movie_overview text;
ALTER TABLE events ADD COLUMN movie_release_date text;

-- Down Migration
ALTER TABLE events DROP COLUMN movie_release_date;
ALTER TABLE events DROP COLUMN movie_overview;
ALTER TABLE events DROP COLUMN movie_poster_path;
ALTER TABLE events DROP COLUMN tmdb_movie_id;
