-- Up Migration

-- Why: Supabase automatically exposes every table in the `public` schema through
-- its REST "Data API", reachable with the anon key (which is public by design).
-- With RLS enabled and NO policies, that API can read and write nothing.
--
-- Our backend is unaffected: it connects as the role that OWNS these tables, and
-- table owners bypass RLS (we deliberately do not use FORCE ROW LEVEL SECURITY).
-- All access goes through the API, where the booking rules live.
--
-- On plain Postgres (local dev, CI) this is harmless.
-- Rule for future migrations: every new table gets ENABLE ROW LEVEL SECURITY.

ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE seats  ENABLE ROW LEVEL SECURITY;
-- The migration tool's bookkeeping table lives in `public` too.
ALTER TABLE pgmigrations ENABLE ROW LEVEL SECURITY;

-- Down Migration

ALTER TABLE pgmigrations DISABLE ROW LEVEL SECURITY;
ALTER TABLE seats  DISABLE ROW LEVEL SECURITY;
ALTER TABLE events DISABLE ROW LEVEL SECURITY;
