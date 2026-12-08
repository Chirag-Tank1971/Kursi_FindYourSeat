import { Router } from 'express';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { Config } from '../../config/env';
import type { BookingService } from '../../modules/bookings/booking.service';
import { withTransaction } from '../../infra/transaction';
import { parseIdempotencyKey, runIdempotent } from '../idempotency';
import { currentUser, requireAuth } from '../middleware/auth';
import { releaseRedisHold } from '../../modules/bookings/hold-strategies/redis';
import { rateLimit } from '../middleware/rate-limit';
import { publishSeatChange } from '../../modules/seat-stream/seat-stream';

const holdBody = z.strictObject({
  eventId: z.uuid(),
  seatIds: z
    .array(z.uuid())
    .min(1)
    .max(20)
    .refine((ids) => new Set(ids).size === ids.length, 'seatIds must not contain duplicates'),
});
const bookingParams = z.object({ id: z.uuid() });

export function bookingsRouter(deps: {
  db: Pool;
  redis: Redis;
  bookings: BookingService;
  config: Pick<
    Config,
    | 'JWT_SECRET'
    | 'JWT_TTL_SECONDS'
    | 'HOLD_STRATEGY'
    | 'ENABLE_RATE_LIMIT'
    | 'RATE_LIMIT_BOOKING_PER_MINUTE'
  >;
  scheduleExpiry?: (bookingId: string, delayMs: number) => Promise<void>;
  recordHold?: (strategy: string, status: number) => void;
}): Router {
  const router = Router();
  router.use('/bookings', requireAuth(deps.config));
  if (deps.config.ENABLE_RATE_LIMIT) {
    router.post(
      '/bookings',
      rateLimit(
        deps.redis,
        'booking-user',
        deps.config.RATE_LIMIT_BOOKING_PER_MINUTE,
        (req) => currentUser(req).id,
      ),
    );
  }

  /** Hold seats. Requires an Idempotency-Key so a retried request never double-books. */
  router.post('/bookings', async (req, res) => {
    res.once('finish', () => deps.recordHold?.(deps.config.HOLD_STRATEGY, res.statusCode));
    const user = currentUser(req);
    const key = parseIdempotencyKey(req.header('idempotency-key'));
    const body = holdBody.parse(req.body);

    const result = await runIdempotent(
      deps.db,
      { userId: user.id, key, scope: 'POST /bookings', request: body },
      async (tx) => ({
        status: 201,
        body: await deps.bookings.holdSeats(tx, user.id, body, req.header('x-admission-token')),
      }),
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    if (!result.replayed && result.status === 201 && deps.redis.status === 'ready') {
      void publishSeatChange(deps.redis, body.eventId).catch((err: unknown) =>
        req.log.warn({ err }, 'seat update could not be published'),
      );
    }
    // The booking has committed. Failure to enqueue does not undo it; the
    // sweeper and lazy expiry recover if Redis or this process goes down.
    if (!result.replayed && result.status === 201 && deps.scheduleExpiry) {
      const booking = result.body as { id: string; expiresAt: string };
      try {
        await deps.scheduleExpiry(
          booking.id,
          Math.max(0, Date.parse(booking.expiresAt) - Date.now()),
        );
      } catch (err) {
        req.log.error(
          { err, bookingId: booking.id },
          'could not schedule expiry; sweeper will recover',
        );
      }
    }
    res.status(result.status).json(result.body);
  });

  router.get('/bookings', async (req, res) => {
    const result = await deps.db.query(
      `SELECT b.id, b.event_id AS "eventId",
              CASE WHEN b.status IN ('HELD', 'PAYMENT_PENDING') AND b.expires_at <= now()
                   THEN 'EXPIRED' ELSE b.status END AS status,
              b.amount_paise AS "amountPaise", b.expires_at AS "expiresAt",
              e.name AS "eventName", e.venue, e.starts_at AS "startsAt",
              json_agg(json_build_object('id', s.id, 'section', s.section, 'row', s.row_label,
                'number', s.seat_number, 'pricePaise', s.price_paise)
                ORDER BY s.section, s.row_label, s.seat_number) AS seats
       FROM bookings b JOIN events e ON e.id = b.event_id
       JOIN booking_seats bs ON bs.booking_id = b.id JOIN seats s ON s.id = bs.seat_id
       WHERE b.user_id = $1 GROUP BY b.id, e.id ORDER BY b.created_at DESC LIMIT 100`,
      [currentUser(req).id],
    );
    res.json({ bookings: result.rows });
  });
  router.get('/bookings/:id', async (req, res) => {
    const { id } = bookingParams.parse(req.params);
    res.json(await deps.bookings.getBooking(currentUser(req).id, id));
  });

  /** Cancel (release) a held booking. Naturally idempotent: cancelling twice is fine. */
  router.delete('/bookings/:id', async (req, res) => {
    const { id } = bookingParams.parse(req.params);
    const userId = currentUser(req).id;
    const booking = await withTransaction(deps.db, (tx) => deps.bookings.cancel(tx, userId, id));
    if (booking.holdStrategy === 'redis') {
      try {
        await releaseRedisHold(
          deps.redis,
          booking.eventId,
          booking.seats.map((seat) => seat.id),
          booking.id,
        );
      } catch (err) {
        req.log.warn(
          { err, bookingId: booking.id },
          'Redis hold cleanup failed; TTL will release it',
        );
      }
    }
    if (deps.redis.status === 'ready') {
      void publishSeatChange(deps.redis, booking.eventId).catch((err: unknown) =>
        req.log.warn({ err }, 'seat update could not be published'),
      );
    }
    res.json(booking);
  });

  return router;
}
