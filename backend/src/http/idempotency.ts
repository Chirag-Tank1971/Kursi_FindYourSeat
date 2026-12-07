import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { isPgError, PG } from '../infra/pg-errors';
import { compensate, type Tx, withTransaction } from '../infra/transaction';
import { AppError } from './errors';

export interface HttpResult {
  status: number;
  body: unknown;
}

export interface IdempotentResult extends HttpResult {
  /** True when this is a stored answer to an earlier identical request. */
  replayed: boolean;
}

interface IdempotencyOptions {
  userId: string;
  key: string;
  /** What the key is used for, e.g. 'POST /bookings'. */
  scope: string;
  /** The request body; reusing a key with a different body is rejected. */
  request: unknown;
}

const KEY_PATTERN = /^[\x21-\x7E]{1,255}$/; // printable ASCII, no spaces

export function parseIdempotencyKey(header: string | undefined): string {
  if (header === undefined || !KEY_PATTERN.test(header)) {
    throw new AppError(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'Send a unique Idempotency-Key header (1-255 printable characters, e.g. a UUID)',
    );
  }
  return header;
}

/**
 * Runs `work` at most once per (user, key) and returns the same response for
 * every retry. Retries happen for real: a phone loses signal after sending
 * "book seat", the app retries, and must not create a second booking.
 *
 * HOW: the key row is inserted FIRST, in the SAME transaction as the work.
 *
 *  - First request: inserts the key, does the work, stores the response, and
 *    commits it all together. Either both the booking and the key exist, or
 *    neither. A crash in the middle leaves nothing behind, so a retry starts
 *    cleanly. (A separate "in progress" flag would need recovery logic for
 *    crashes; this design has nothing to recover.)
 *  - A concurrent retry with the same key: its INSERT waits on the primary key
 *    until the first transaction commits, then sees the stored response.
 *  - A later retry: finds the row and replays the stored response.
 *
 * Expected failures (4xx, e.g. SEAT_UNAVAILABLE) are final answers and are
 * stored too: a savepoint undoes the work but keeps the key. Unexpected
 * errors (5xx) and retryable ones (SEAT_BUSY) roll everything back, so the
 * client can retry with the same key.
 */
export async function runIdempotent(
  db: Pool,
  options: IdempotencyOptions,
  work: (tx: Tx) => Promise<HttpResult>,
): Promise<IdempotentResult> {
  const requestHash = hashRequest(options.scope, options.request);

  return withTransaction(db, async (tx) => {
    let inserted: boolean;
    try {
      const res = await tx.query(
        `INSERT INTO idempotency_keys
           (user_id, key, scope, request_hash, response_code, response_body)
         VALUES ($1, $2, $3, $4, 0, 'null')
         ON CONFLICT (user_id, key) DO NOTHING`,
        [options.userId, options.key, options.scope, requestHash],
      );
      inserted = res.rowCount === 1;
    } catch (err) {
      // Waited longer than lock_timeout for another request with this key.
      if (isPgError(err, PG.LOCK_NOT_AVAILABLE)) throw inProgressError();
      throw err;
    }

    if (!inserted) return replay(tx, options, requestHash);

    await tx.query('SAVEPOINT idempotent_work');
    let result: HttpResult;
    try {
      result = await work(tx);
    } catch (err) {
      if (!(err instanceof AppError) || err.status >= 500 || err.retryable) throw err;
      await tx.query('ROLLBACK TO SAVEPOINT idempotent_work');
      await compensate(tx);
      result = { status: err.status, body: err.toBody() };
    }

    await tx.query(
      `UPDATE idempotency_keys SET response_code = $3, response_body = $4
       WHERE user_id = $1 AND key = $2`,
      [options.userId, options.key, result.status, JSON.stringify(result.body)],
    );
    return { ...result, replayed: false };
  });
}

async function replay(
  tx: Tx,
  options: IdempotencyOptions,
  requestHash: string,
): Promise<IdempotentResult> {
  const { rows } = await tx.query<{
    scope: string;
    request_hash: string;
    response_code: number;
    response_body: unknown;
  }>(
    `SELECT scope, request_hash, response_code, response_body
     FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
    [options.userId, options.key],
  );
  const stored = rows[0];
  if (!stored) throw inProgressError(); // deleted meanwhile; extremely unlikely
  if (stored.scope !== options.scope || stored.request_hash !== requestHash) {
    throw new AppError(
      422,
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used for a different request',
    );
  }
  return { status: stored.response_code, body: stored.response_body, replayed: true };
}

function inProgressError(): AppError {
  return new AppError(
    409,
    'IDEMPOTENCY_REQUEST_IN_PROGRESS',
    'A request with this Idempotency-Key is still being processed, retry shortly',
    undefined,
    true,
  );
}

/** Same body with keys in a different order must hash the same. */
export function hashRequest(scope: string, request: unknown): string {
  return createHash('sha256')
    .update(scope)
    .update('\n')
    .update(canonicalJson(request))
    .digest('hex');
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
