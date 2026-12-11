import { randomUUID } from 'node:crypto';
import express, { type Express } from 'express';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { pinoHttp } from 'pino-http';
import type { Config } from '../config/env';
import type { Logger } from '../infra/logger';
import { BookingService } from '../modules/bookings/booking.service';
import { getHoldStrategy } from '../modules/bookings/hold-strategies';
import { errorHandler, notFoundHandler } from './middleware/error-handler';
import { requireAuth } from './middleware/auth';
import { authRouter } from './routes/auth';
import { bookingsRouter } from './routes/bookings';
import { eventsRouter } from './routes/events';
import { healthRouter } from './routes/health';
import { fakePaymentsRouter } from './routes/fake-payments';
import { razorpayWebhookRouter } from './routes/razorpay-webhook';
import { createMetrics } from '../infra/metrics';
import { rateLimit } from './middleware/rate-limit';
import { razorpayPaymentsRouter } from './routes/razorpay-payments';
import { RazorpayProvider } from '../modules/payments/razorpay.provider';
import type { OrderProvider } from '../modules/payments/razorpay-order';
import { requireAdmission } from '../modules/waiting-room/waiting-room';
import { waitingRoomRouter } from './routes/waiting-room';
import { seatStreamRouter } from './routes/seat-stream';
import { partyRouter } from './routes/party';
import { upcomingRouter } from './routes/upcoming';
import { movieDetailsRouter } from './routes/movie-details';
import { cinemasRouter } from './routes/cinemas';

export interface AppDeps {
  db: Pool;
  redis: Redis;
  logger: Logger;
  config: Config;
  scheduleExpiry?: (bookingId: string, delayMs: number) => Promise<void>;
  razorpayProvider?: OrderProvider;
}

/**
 * Builds the Express app from its dependencies, without listening on a port.
 * Tests call this directly with their own Pool/Redis (dependency injection),
 * and api.ts calls it with the real ones.
 */
export function createApp(deps: AppDeps): Express {
  const app = express();

  app.disable('x-powered-by');
  const metrics = deps.config.ENABLE_METRICS ? createMetrics() : undefined;
  // Behind Nginx (Phase 5): trust the first proxy so req.ip is the real client IP,
  // which per-IP rate limiting depends on.
  app.set('trust proxy', deps.config.TRUST_PROXY ? 1 : false);

  app.use(
    pinoHttp({
      logger: deps.logger,
      // Reuse the caller's request id (e.g. from Nginx) so one id follows a
      // request through every service's logs.
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id =
          typeof incoming === 'string' && /^[\w-]{1,64}$/.test(incoming) ? incoming : randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false },
    }),
  );

  if (metrics) {
    app.use(metrics.middleware);
    app.get('/metrics', async (_req, res) => {
      res.setHeader('Content-Type', metrics.registry.contentType);
      res.end(await metrics.registry.metrics());
    });
  }

  // The real order, reconciliation and refund paths are not complete yet.
  // Keep webhook experiments out of production until the full flow is ready.
  if (deps.config.RAZORPAY_WEBHOOK_SECRET && deps.config.NODE_ENV !== 'production') {
    app.use(razorpayWebhookRouter(deps.db, deps.redis, deps.config.RAZORPAY_WEBHOOK_SECRET));
  }
  app.use(express.json({ limit: '100kb' }));

  const bookings = new BookingService({
    db: deps.db,
    strategy: getHoldStrategy(deps.config.HOLD_STRATEGY, deps.redis),
    holdSeconds: deps.config.HOLD_DURATION_SECONDS,
    requireAdmission: (userId, eventId, token) =>
      requireAdmission(deps.redis, deps.config.JWT_SECRET, eventId, userId, token),
  });

  app.use(healthRouter(deps));
  // Before the global per-IP limit: it has its own (see routes/party.ts).
  app.use(partyRouter(deps));
  if (deps.config.ENABLE_RATE_LIMIT) {
    app.use(
      rateLimit(
        deps.redis,
        'ip',
        deps.config.RATE_LIMIT_IP_PER_MINUTE,
        (req) => req.ip ?? 'unknown',
      ),
    );
  }
  // Opt-in only: dev login has no password check (DECISIONS.md D36).
  app.use(authRouter(deps));
  app.use(eventsRouter(deps));
  app.use(upcomingRouter(deps.config.TMDB_READ_ACCESS_TOKEN));
  app.use(movieDetailsRouter(deps.config.TMDB_READ_ACCESS_TOKEN));
  // Place searches can incur provider charges; always limit requests per IP.
  app.use(
    '/cinemas',
    rateLimit(deps.redis, 'cinema-search', 10, (req) => req.ip ?? 'unknown'),
  );
  app.use('/cinemas/demo-screening', requireAuth(deps.config));
  app.use(cinemasRouter(deps.config.GOOGLE_PLACES_API_KEY, deps.db));
  app.use(seatStreamRouter(deps));
  app.use(waitingRoomRouter(deps));
  if (
    deps.config.ENABLE_FAKE_PAYMENTS &&
    (deps.config.NODE_ENV !== 'production' || deps.config.ENABLE_DEMO_MODE)
  ) {
    if (deps.config.NODE_ENV === 'production')
      deps.logger.warn('Demo payments are enabled: no real money is charged');
    app.use(fakePaymentsRouter(deps));
  }
  if (
    deps.config.ENABLE_RAZORPAY_TEST_MODE &&
    deps.config.NODE_ENV !== 'production' &&
    deps.config.RAZORPAY_KEY_ID &&
    deps.config.RAZORPAY_KEY_SECRET
  ) {
    const provider =
      deps.razorpayProvider ??
      new RazorpayProvider(deps.config.RAZORPAY_KEY_ID, deps.config.RAZORPAY_KEY_SECRET);
    app.use(
      razorpayPaymentsRouter({ db: deps.db, redis: deps.redis, config: deps.config, provider }),
    );
  }
  app.use(
    bookingsRouter({ ...deps, bookings, ...(metrics ? { recordHold: metrics.recordHold } : {}) }),
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
