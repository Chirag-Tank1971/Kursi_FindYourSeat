import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { TEST_DATABASE_URL, TEST_DB_SCHEMA } from './test-env';

/**
 * Runs once before the whole suite: bring the test schema up to date using the
 * SAME migration files and tool as production. Tests therefore run against the
 * real schema (constraints, partial indexes), not a hand-made copy.
 *
 * We call the CLI instead of importing node-pg-migrate because it is an
 * ES module and Jest runs our tests as CommonJS.
 */
export default function globalSetup(): void {
  const backendDir = path.resolve(__dirname, '../..');
  const cli = path.join(backendDir, 'node_modules', 'node-pg-migrate', 'bin', 'node-pg-migrate.js');

  try {
    execFileSync(
      process.execPath,
      [
        cli,
        'up',
        '--migrations-dir',
        'migrations',
        '--migration-file-language',
        'sql',
        // Tables AND the migration bookkeeping table live in the test schema.
        '--schema',
        TEST_DB_SCHEMA,
        '--create-schema',
        '--migrations-schema',
        TEST_DB_SCHEMA,
        '--create-migrations-schema',
      ],
      {
        cwd: backendDir,
        env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
        stdio: 'pipe',
      },
    );
  } catch (err) {
    const stderr = (err as { stderr?: Buffer }).stderr?.toString() ?? '';
    const safeUrl = TEST_DATABASE_URL.replace(/:\/\/([^:/@]+):[^@]*@/, '://$1:***@');
    throw new Error(
      `Could not migrate the test schema "${TEST_DB_SCHEMA}" at ${safeUrl}.\n` +
        `Check DATABASE_URL in backend/.env.\n\n${stderr}`,
      { cause: err },
    );
  }
}
