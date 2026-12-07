import { Pool } from 'pg';
import type { Config } from '../config/env';
import type { Logger } from './logger';

/**
 * One bounded connection pool per process.
 *
 * Why bounded: Postgres handles a few dozen busy connections well and thousands
 * badly. During a traffic spike we would rather queue (or reject) requests in
 * Node than overload the database that guarantees "never sold twice".
 */
export function createPool(
  config: Pick<
    Config,
    'DATABASE_URL' | 'DB_SCHEMA' | 'DB_POOL_MAX' | 'DB_STATEMENT_TIMEOUT_MS' | 'DB_LOCK_TIMEOUT_MS'
  >,
  logger: Logger,
): Pool {
  /**
   * Per-session settings, applied with SET when each new connection opens.
   *
   * Why not pg's own fields (statement_timeout, lock_timeout, options)? Those
   * are sent as connection startup parameters, and Supabase's pooler
   * (Supavisor) silently DROPS all of them except search_path, so the timeouts
   * would simply not exist in production. A SET works through any pooler in
   * session mode. Cost: one round trip per NEW connection; the pool reuses them.
   * test/integration/db-session.test.ts proves the settings really apply.
   *
   * The pool's onConnect hook is awaited before the connection is handed out,
   * so the SET finishes before the first real query (no overlapping queries on
   * one client). If it fails, the connection is discarded instead of being used
   * without timeouts. All values are validated by config (a plain identifier
   * and integers), so embedding them is safe.
   */
  const sessionSetup = [
    `SET search_path TO ${config.DB_SCHEMA}`,
    // Fail fast during a spike instead of letting slow queries pile up.
    `SET statement_timeout = ${config.DB_STATEMENT_TIMEOUT_MS}`,
    `SET lock_timeout = ${config.DB_LOCK_TIMEOUT_MS}`,
    // A transaction left open (e.g. a bug that forgets COMMIT) would hold row
    // locks forever and freeze seat sales. Postgres kills such sessions.
    'SET idle_in_transaction_session_timeout = 10000',
    `SET application_name = 'kursi'`,
  ].join('; ');

  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    max: config.DB_POOL_MAX,
    // Supabase is far away over the internet: allow time for the TLS handshake.
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    // @types/pg types this hook as returning void, but pg-pool awaits a
    // returned promise before handing the connection out (pg-pool 3.x source).
    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    onConnect: async (client) => {
      try {
        await client.query(sessionSetup);
      } catch (err) {
        logger.error({ err }, 'failed to apply postgres session settings');
        throw err;
      }
    },
  });

  // An idle client can error (e.g. Postgres restarted). Without this listener
  // the error is unhandled and crashes the process.
  pool.on('error', (err) => logger.error({ err }, 'idle postgres client error'));

  return pool;
}
