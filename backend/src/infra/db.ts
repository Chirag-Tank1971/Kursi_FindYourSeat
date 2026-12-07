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
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    max: config.DB_POOL_MAX,
    // Supabase is far away over the internet: allow time for the TLS handshake.
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
  });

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
   * pg queues queries per client in order, so this SET always runs before the
   * first real query on the connection. All values are validated by config
   * (a plain identifier and integers), so embedding them is safe.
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

  pool.on('connect', (client) => {
    client.query(sessionSetup).catch((err: unknown) => {
      logger.error({ err }, 'failed to apply postgres session settings');
    });
  });

  // An idle client can error (e.g. Postgres restarted). Without this listener
  // the error is unhandled and crashes the process.
  pool.on('error', (err) => logger.error({ err }, 'idle postgres client error'));

  return pool;
}
