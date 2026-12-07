import type { Pool, PoolClient } from 'pg';

/** A client inside an open transaction. Only code given one may write. */
export type Tx = PoolClient;

/**
 * Runs `work` inside BEGIN ... COMMIT on one pooled connection.
 * Any thrown error rolls everything back, so a half-done booking can never be
 * committed. The connection always goes back to the pool.
 */
export async function withTransaction<T>(pool: Pool, work: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let connectionBroken = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ROLLBACK failed: the connection is in an unknown state. Destroy it
      // instead of handing it to the next request.
      connectionBroken = true;
    }
    throw err;
  } finally {
    client.release(connectionBroken);
  }
}
