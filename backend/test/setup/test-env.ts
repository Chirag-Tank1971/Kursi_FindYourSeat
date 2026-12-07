import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Where the tests run.
 *
 * Locally: the same Supabase database as development (DATABASE_URL from
 * backend/.env) but in a SEPARATE SCHEMA, `kursi_test`. Tests wipe their
 * tables before each run; your development data in `public` is never touched.
 *
 * In CI: a throwaway Postgres container (TEST_DATABASE_URL set by the workflow).
 */
const envFile = path.resolve(__dirname, '../../.env');
// Does not override variables that are already set (e.g. by CI).
if (existsSync(envFile)) process.loadEnvFile(envFile);

const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) {
  throw new Error('Set DATABASE_URL (or TEST_DATABASE_URL) in backend/.env to run the tests.');
}

export const TEST_DATABASE_URL = url;
export const TEST_DB_SCHEMA = process.env.TEST_DB_SCHEMA ?? 'kursi_test';
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';

// Safety net: the suite TRUNCATEs tables. Never let it point at real data.
if (TEST_DB_SCHEMA === 'public') {
  throw new Error('TEST_DB_SCHEMA must not be "public": tests delete all rows in their schema.');
}
