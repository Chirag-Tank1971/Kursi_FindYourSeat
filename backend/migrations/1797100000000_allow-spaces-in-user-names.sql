-- Up Migration

-- Dev-login names may contain single spaces between words ("Asha Rao").
-- Same rule as the API validation in src/http/routes/auth.ts: no leading,
-- trailing or double spaces, so "Asha" and "Asha " cannot become two users.
ALTER TABLE users DROP CONSTRAINT users_name_check;
ALTER TABLE users ADD CONSTRAINT users_name_check CHECK (
  char_length(name) BETWEEN 2 AND 40 AND name ~ '^[A-Za-z0-9_.-]+( [A-Za-z0-9_.-]+)*$'
);

-- Down Migration
-- Fails if a user with a space in their name exists; rename or delete them first.
ALTER TABLE users DROP CONSTRAINT users_name_check;
ALTER TABLE users ADD CONSTRAINT users_name_check CHECK (name ~ '^[A-Za-z0-9_.-]{2,40}$');
