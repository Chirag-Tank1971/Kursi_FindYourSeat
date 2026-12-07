import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { TEST_DATABASE_URL } from './test-env';

/**
 * Runs once before the whole suite: bring the test database schema up to date
 * using the SAME migration files and tool as production. Tests therefore run
 * against the real schema (constraints, partial indexes), not a hand-made copy.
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
      [cli, 'up', '--migrations-dir', 'migrations', '--migration-file-language', 'sql'],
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
      `Could not migrate the test database at ${safeUrl}.\n` +
        `Is local Postgres running, and do the 'kursi' role and 'kursi_test' database exist?\n` +
        `See "Local setup" in README.md.\n\n${stderr}`,
      { cause: err },
    );
  }
}
