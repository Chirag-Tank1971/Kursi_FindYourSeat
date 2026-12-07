import type { Pool } from 'pg';
import { withTransaction } from '../infra/transaction';
import { AppError } from './errors';
import { hashRequest, type HttpResult, type IdempotentResult } from './idempotency';

/** Reserve a durable key before work that must run outside a DB transaction. */
export async function runRecoverable(
  db: Pool,
  options: { userId: string; key: string; scope: string; request: unknown },
  work: () => Promise<HttpResult>,
): Promise<IdempotentResult> {
  const hash = hashRequest(options.scope, options.request);
  const previous = await withTransaction(db, async (tx) => {
    await tx.query(
      `INSERT INTO idempotency_keys (user_id, key, scope, request_hash, response_code, response_body)
      VALUES ($1, $2, $3, $4, 0, 'null') ON CONFLICT DO NOTHING`,
      [options.userId, options.key, options.scope, hash],
    );
    const { rows } = await tx.query<{
      scope: string;
      request_hash: string;
      response_code: number;
      response_body: unknown;
    }>(
      `SELECT scope, request_hash, response_code, response_body FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
      [options.userId, options.key],
    );
    const row = rows[0];
    if (!row)
      throw new AppError(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS', 'Retry shortly', undefined, true);
    if (row.scope !== options.scope || row.request_hash !== hash)
      throw new AppError(
        422,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for a different request',
      );
    return row.response_code === 0
      ? undefined
      : { status: row.response_code, body: row.response_body, replayed: true };
  });
  if (previous) return previous;

  let result: HttpResult;
  try {
    result = await work();
  } catch (err) {
    if (!(err instanceof AppError) || err.status >= 500 || err.retryable) throw err;
    result = { status: err.status, body: err.toBody() };
  }
  return withTransaction(db, async (tx) => {
    const updated = await tx.query(
      `UPDATE idempotency_keys SET response_code = $3, response_body = $4
      WHERE user_id = $1 AND key = $2 AND response_code = 0`,
      [options.userId, options.key, result.status, JSON.stringify(result.body)],
    );
    if (updated.rowCount) return { ...result, replayed: false };
    const { rows } = await tx.query<{ response_code: number; response_body: unknown }>(
      `SELECT response_code, response_body FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
      [options.userId, options.key],
    );
    if (!rows[0])
      throw new AppError(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS', 'Retry shortly', undefined, true);
    return { status: rows[0].response_code, body: rows[0].response_body, replayed: true };
  });
}
