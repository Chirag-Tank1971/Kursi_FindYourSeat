import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { withTransaction } from '../infra/transaction';
import { transition } from '../modules/bookings/state-machine';
import { releaseRedisHold } from '../modules/bookings/hold-strategies/redis';
import { publishSeatChange } from '../modules/seat-stream/seat-stream';

async function publishExpiredChanges(db: Pool, redis: Redis, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const { rows } = await db.query<{ event_id: string }>(
    `SELECT DISTINCT event_id FROM bookings WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  for (const row of rows) await publishSeatChange(redis, row.event_id);
}

async function releaseExpiredRedisHolds(db: Pool, redis: Redis, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const { rows } = await db.query<{ id: string; event_id: string; seat_ids: string[] }>(
    `SELECT b.id, b.event_id, array_agg(bs.seat_id) AS seat_ids
     FROM bookings b JOIN booking_seats bs ON bs.booking_id = b.id
     WHERE b.id = ANY($1::uuid[]) AND b.hold_strategy = 'redis'
     GROUP BY b.id`,
    [ids],
  );
  for (const row of rows) await releaseRedisHold(redis, row.event_id, row.seat_ids, row.id);
}

/** Expire only when the database says the deadline has passed. */
export async function expireBooking(db: Pool, bookingId: string, redis?: Redis): Promise<boolean> {
  const expired = await withTransaction(db, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `SELECT id FROM bookings
       WHERE id = $1 AND status IN ('HELD', 'PAYMENT_PENDING') AND expires_at <= now()
       FOR UPDATE`,
      [bookingId],
    );
    if (!rows[0]) return false;
    return (await transition(tx, [bookingId], ['HELD', 'PAYMENT_PENDING'], 'EXPIRED')).length === 1;
  });
  if (expired && redis) {
    try {
      await releaseExpiredRedisHolds(db, redis, [bookingId]);
    } finally {
      await publishExpiredChanges(db, redis, [bookingId]);
    }
  }
  return expired;
}

/** Claim a bounded batch so multiple workers can sweep without blocking each other. */
export async function sweepExpired(db: Pool, batchSize = 100, redis?: Redis): Promise<number> {
  const changed = await withTransaction(db, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `SELECT id FROM bookings
       WHERE status IN ('HELD', 'PAYMENT_PENDING') AND expires_at <= now()
       ORDER BY expires_at, id
       LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [batchSize],
    );
    const changed = await transition(
      tx,
      rows.map((row) => row.id),
      ['HELD', 'PAYMENT_PENDING'],
      'EXPIRED',
    );
    return changed;
  });
  if (redis && changed.length) {
    try {
      await releaseExpiredRedisHolds(db, redis, changed);
    } finally {
      await publishExpiredChanges(db, redis, changed);
    }
  }
  return changed.length;
}
