import { randomUUID } from 'node:crypto';
import express, { type Express } from 'express';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { pinoHttp } from 'pino-http';
import type { Logger } from '../infra/logger';
import { errorHandler, notFoundHandler } from './middleware/error-handler';
import { healthRouter } from './routes/health';

export interface AppDeps {
  db: Pool;
  redis: Redis;
  logger: Logger;
}

/**
 * Builds the Express app from its dependencies, without listening on a port.
 * Tests call this directly with their own Pool/Redis (dependency injection),
 * and api.ts calls it with the real ones.
 */
export function createApp(deps: AppDeps): Express {
  const app = express();

  app.disable('x-powered-by');
  // Behind Nginx (Phase 5): trust the first proxy so req.ip is the real client IP,
  // which per-IP rate limiting depends on.
  app.set('trust proxy', 1);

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

  app.use(express.json({ limit: '100kb' }));

  app.use(healthRouter(deps));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
