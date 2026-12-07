/**
 * Integration tests run against REAL Postgres (Supabase, kursi_test schema) and Redis,
 * because the things we test (row locks, unique indexes, Lua atomicity) cannot
 * be faked meaningfully with mocks.
 *
 * @type {import('jest').Config}
 */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  testMatch: ['**/*.test.ts'],
  // SWC strips types only (fast). Type errors are caught by `tsc --noEmit` in CI.
  transform: {
    '^.+\\.ts$': [
      '@swc/jest',
      { jsc: { parser: { syntax: 'typescript' }, target: 'es2023' }, module: { type: 'commonjs' } },
    ],
  },
  setupFiles: ['<rootDir>/test/setup/env.ts'],
  globalSetup: '<rootDir>/test/setup/global-setup.ts',
  testTimeout: 20_000,
};
