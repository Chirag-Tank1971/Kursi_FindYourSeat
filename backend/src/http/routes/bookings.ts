import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Config } from '../../config/env';
import type { BookingService } from '../../modules/bookings/booking.service';
import { withTransaction } from '../../infra/transaction';
import { parseIdempotencyKey, runIdempotent } from '../idempotency';
import { currentUser, requireAuth } from '../middleware/auth';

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
  bookings: BookingService;
  config: Pick<Config, 'JWT_SECRET' | 'JWT_TTL_SECONDS'>;
}): Router {
  const router = Router();
  router.use('/bookings', requireAuth(deps.config));

  /** Hold seats. Requires an Idempotency-Key so a retried request never double-books. */
  router.post('/bookings', async (req, res) => {
    const user = currentUser(req);
    const key = parseIdempotencyKey(req.header('idempotency-key'));
    const body = holdBody.parse(req.body);

    const result = await runIdempotent(
      deps.db,
      { userId: user.id, key, scope: 'POST /bookings', request: body },
      async (tx) => ({ status: 201, body: await deps.bookings.holdSeats(tx, user.id, body) }),
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status).json(result.body);
  });

  router.get('/bookings/:id', async (req, res) => {
    const { id } = bookingParams.parse(req.params);
    res.json(await deps.bookings.getBooking(currentUser(req).id, id));
  });

  /** Cancel (release) a held booking. Naturally idempotent: cancelling twice is fine. */
  router.delete('/bookings/:id', async (req, res) => {
    const { id } = bookingParams.parse(req.params);
    const userId = currentUser(req).id;
    res.json(await withTransaction(deps.db, (tx) => deps.bookings.cancel(tx, userId, id)));
  });

  return router;
}
