/**
 * Tests use their own database (kursi_test) and Redis DB index (1), so running
 * the test suite never touches development data.
 */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://kursi:kursi@localhost:5433/kursi_test';
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';
