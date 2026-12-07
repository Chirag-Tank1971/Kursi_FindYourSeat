import { Router } from 'express';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { Config } from '../../config/env';
import { createOrRecoverOrder, type OrderProvider } from '../../modules/payments/razorpay-order';
import { parseIdempotencyKey } from '../idempotency';
import { runRecoverable } from '../recoverable-idempotency';
import { currentUser, requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rate-limit';

export function razorpayPaymentsRouter(deps: {
  db: Pool;
  redis: Redis;
  config: Config;
  provider: OrderProvider;
}): Router {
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
    const result = await runRecoverable(
      deps.db,
      {
        userId: currentUser(req).id,
        key: parseIdempotencyKey(req.header('idempotency-key')),
        scope: 'POST /bookings/:id/payment',
        request: { id },
      },
      async () => ({
        status: 200,
        body: await createOrRecoverOrder(deps.db, deps.provider, currentUser(req).id, id),
      }),
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status).json(result.body);
  });
  return router;
}
