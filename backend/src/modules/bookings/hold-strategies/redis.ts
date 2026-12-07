import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { AppError } from '../../../http/errors';
import { isUniqueViolation } from '../../../infra/pg-errors';
import { onRollback } from '../../../infra/transaction';
import { BookingErrors } from '../errors';
import { expireOverdueBlockers, findTakenSeats, insertHeldBooking, loadSeats } from './shared';
import type { HoldStrategy } from './types';
import type { Tx } from '../../../infra/transaction';

const acquireScript = `
  for i, key in ipairs(KEYS) do
    if redis.call('exists', key) == 1 then return 0 end
  end
  for i, key in ipairs(KEYS) do redis.call('set', key, ARGV[1], 'PX', ARGV[2]) end
  return 1
`;
const releaseScript = `
  for i, key in ipairs(KEYS) do
    if redis.call('get', key) == ARGV[1] then redis.call('del', key) end
  end
  return 1
`;

function keys(eventId: string, seatIds: string[]): string[] {
  return seatIds.map((seatId) => `hold:{${eventId}}:${seatId}`);
}

/** Remove keys only when their owner is known to be finished or overdue in Postgres. */
async function clearExpiredOwners(
  tx: Tx,
  redis: Redis,
  eventId: string,
  seatIds: string[],
): Promise<void> {
  let owners: (string | null)[];
  try {
    owners = await redis.mget(...keys(eventId, seatIds));
  } catch {
    throw redisUnavailable();
  }
  const ids = [
    ...new Set(
      owners.filter(
        (owner): owner is string =>
          owner !== null &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(owner),
      ),
    ),
  ];
  if (!ids.length) return;
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM bookings WHERE event_id = $1 AND id = ANY($2::uuid[])
       AND (status IN ('EXPIRED', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED')
         OR (status IN ('HELD', 'PAYMENT_PENDING') AND expires_at <= now()))
     ORDER BY id FOR UPDATE`,
    [eventId, ids],
  );
  for (const row of rows) {
    const ownedSeats = seatIds.filter((_, index) => owners[index] === row.id);
    try {
      await releaseRedisHold(redis, eventId, ownedSeats, row.id);
    } catch {
      throw redisUnavailable();
    }
  }
}

function redisUnavailable(): AppError {
  return new AppError(
    503,
    'REDIS_UNAVAILABLE',
    'Seat reservation service is unavailable',
    undefined,
    true,
  );
}

export async function releaseRedisHold(
  redis: Redis,
  eventId: string,
  seatIds: string[],
  bookingId: string,
): Promise<void> {
  if (seatIds.length === 0) return;
  const redisKeys = keys(eventId, seatIds);
  await redis.eval(releaseScript, redisKeys.length, ...redisKeys, bookingId);
}

export function redisStrategy(redis: Redis): HoldStrategy {
  return {
    name: 'redis',
    async hold(tx, request) {
      const seats = await loadSeats(tx, request, { lock: false });
      const bookingId = randomUUID();
      const redisKeys = keys(request.eventId, request.seatIds);
      const acquire = async () => {
        try {
          return await redis.eval(
            acquireScript,
            redisKeys.length,
            ...redisKeys,
            bookingId,
            String((request.holdSeconds + 15) * 1000),
          );
        } catch {
          throw redisUnavailable();
        }
      };
      let acquired = await acquire();
      if (acquired !== 1) {
        await clearExpiredOwners(tx, redis, request.eventId, request.seatIds);
        acquired = await acquire();
      }
      if (acquired !== 1) throw BookingErrors.seatBusy();
      onRollback(tx, () => releaseRedisHold(redis, request.eventId, request.seatIds, bookingId));
      await expireOverdueBlockers(tx, request);
      await tx.query('SAVEPOINT redis_insert');
      try {
        return await insertHeldBooking(tx, request, seats, 'redis', bookingId);
      } catch (err) {
        if (isUniqueViolation(err, 'booking_seats_one_active')) {
          await tx.query('ROLLBACK TO SAVEPOINT redis_insert');
          const taken = await findTakenSeats(tx, request);
          throw BookingErrors.seatUnavailable(taken.length ? taken : request.seatIds);
        }
        throw err;
      }
    },
  };
}
