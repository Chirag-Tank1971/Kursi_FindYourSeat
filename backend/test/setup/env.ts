import { TEST_DATABASE_URL, TEST_DB_SCHEMA, TEST_REDIS_URL } from './test-env';

// Runs in every test worker before the tests load.
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.DB_SCHEMA = TEST_DB_SCHEMA;
process.env.REDIS_URL = TEST_REDIS_URL;
// Small pool: the Supabase session pooler limits total connections, and the
// dev server may be running at the same time.
process.env.DB_POOL_MAX = '5';
// Test-only secret; real environments set their own random value.
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';
process.env.ENABLE_DEV_LOGIN = 'true';

// backend/.env is loaded only for the database address. The feature switches a
// developer turns on there (fake payments, Redis holds, rate limits ...) must
// not leak in: every test starts from the defaults and enables what it tests
// explicitly, exactly as in CI where there is no .env.
for (const flag of [
  'ENABLE_FAKE_PAYMENTS',
  'ENABLE_DEMO_MODE',
  'ENABLE_RAZORPAY_TEST_MODE',
  'ENABLE_METRICS',
  'ENABLE_RATE_LIMIT',
  'TRUST_PROXY',
  'ENABLE_WAITING_ROOM_WORKER',
]) {
  process.env[flag] = 'false';
}
process.env.HOLD_STRATEGY = 'pg-lock';
