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
    'DATABASE_URL' | 'DB_POOL_MAX' | 'DB_STATEMENT_TIMEOUT_MS' | 'DB_LOCK_TIMEOUT_MS'
  >,
  logger: Logger,
): Pool {
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    max: config.DB_POOL_MAX,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    // Server-side limits applied to every connection:
    statement_timeout: config.DB_STATEMENT_TIMEOUT_MS,
    lock_timeout: config.DB_LOCK_TIMEOUT_MS,
    // A transaction left open (e.g. a bug that forgets COMMIT) would hold row
    // locks forever and freeze seat sales. Postgres kills such sessions.
    idle_in_transaction_session_timeout: 10_000,
    application_name: 'kursi',
  });

  // An idle client can error (e.g. Postgres restarted). Without this listener
  // the error is unhandled and crashes the process.
  pool.on('error', (err) => logger.error({ err }, 'idle postgres client error'));

  return pool;
}
