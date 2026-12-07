import { Router } from 'express';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { Config } from '../../config/env';
import { simulateFakePayment, startFakePayment } from '../../modules/payments/fake.service';
import { parseIdempotencyKey, runIdempotent } from '../idempotency';
import { currentUser, requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rate-limit';
import { publishSeatChange } from '../../modules/seat-stream/seat-stream';

export function fakePaymentsRouter(deps: { db: Pool; redis: Redis; config: Config }): Router {
  const router = Router();
  if (deps.config.ENABLE_RATE_LIMIT) {
    router.post(
      '/bookings/:id/payment',
      requireAuth(deps.config),
      rateLimit(
        deps.redis,
        'payment-user',
        deps.config.RATE_LIMIT_BOOKING_PER_MINUTE,
        (req) => currentUser(req).id,
      ),
    );
  }
  router.post('/bookings/:id/payment', requireAuth(deps.config), async (req, res) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    z.strictObject({}).parse(req.body ?? {});
    const result = await runIdempotent(
      deps.db,
      {
        userId: currentUser(req).id,
        key: parseIdempotencyKey(req.header('idempotency-key')),
        scope: 'POST /bookings/:id/payment',
        request: { id },
      },
      async (tx) => ({ status: 200, body: await startFakePayment(tx, currentUser(req).id, id) }),
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status).json(result.body);
  });
  router.post('/dev/fake-checkout/:orderId', requireAuth(deps.config), async (req, res) => {
    const { orderId } = z.object({ orderId: z.string().min(1).max(80) }).parse(req.params);
    const body = z.strictObject({ outcome: z.enum(['captured', 'failed']) }).parse(req.body);
    const result = await runIdempotent(
      deps.db,
      {
        userId: currentUser(req).id,
        key: parseIdempotencyKey(req.header('idempotency-key')),
        scope: 'POST /dev/fake-checkout/:orderId',
        request: { orderId, ...body },
      },
      async (tx) => ({
        status: 200,
        body: await simulateFakePayment(tx, currentUser(req).id, orderId, body.outcome),
      }),
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    if (
      !result.replayed &&
      result.status === 200 &&
      body.outcome === 'captured' &&
      deps.redis.status === 'ready'
    ) {
      const { bookingId } = result.body as { bookingId: string };
      void deps.db
        .query<{ event_id: string }>(`SELECT event_id FROM bookings WHERE id = $1`, [bookingId])
        .then(async (event) => {
          if (event.rows[0]) await publishSeatChange(deps.redis, event.rows[0].event_id);
        })
        .catch((err: unknown) => req.log.warn({ err }, 'seat update could not be published'));
    }
    res.status(result.status).json(result.body);
  });
  return router;
}
