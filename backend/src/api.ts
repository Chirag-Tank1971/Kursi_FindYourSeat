import { loadConfig } from './config/env';
import { Queue } from 'bullmq';
import { createApp } from './http/app';
import { createPool } from './infra/db';
import { createLogger } from './infra/logger';
import { closeRedis, createRedis } from './infra/redis';
import { importMovies } from './scripts/import-movies';

function main(): void {
  const config = loadConfig();
  const logger = createLogger(config);
  const db = createPool(config, logger);
  const redis = createRedis(config.REDIS_URL, logger);
  const expiryQueue = new Queue('expiry', { connection: redis });
  expiryQueue.on('error', (err) => logger.error({ err }, 'expiry queue error'));

  const app = createApp({
    db,
    redis,
    logger,
    config,
    scheduleExpiry: async (bookingId, delayMs) => {
      await expiryQueue.add(
        'expire',
        { bookingId },
        {
          jobId: `expire-${bookingId}`,
          delay: delayMs,
          attempts: 3,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: 1000,
          removeOnFail: 1000,
        },
      );
    },
  });
  const server = app.listen(config.PORT, () => {
    logger.info(
      { port: config.PORT, env: config.NODE_ENV, holdStrategy: config.HOLD_STRATEGY },
      'kursi api listening',
    );
  });

  // Keep "Showing now" in step with what is in cinemas: on start, then every
  // 6 hours. Safe to run from several instances at once (it only upserts).
  const token = config.TMDB_READ_ACCESS_TOKEN;
  const refreshMovies = () => {
    if (!token) return;
    importMovies(db, token)
      .then((count) => logger.info({ count }, 'showing now refreshed from TMDB'))
      .catch((err: unknown) => {
        logger.error({ err }, 'showing now refresh failed, trying again in 2 minutes');
        setTimeout(refreshMovies, 2 * 60_000).unref();
      });
  };
  refreshMovies();
  setInterval(refreshMovies, 6 * 60 * 60_000).unref();

  /**
   * Graceful shutdown. On deploy or scale-down, Docker sends SIGTERM. We:
   *  1. stop accepting new connections,
   *  2. let in-flight requests finish (a half-finished booking transaction
   *     would otherwise be rolled back by a hard kill),
   *  3. close the pools.
   * A timer forces exit if something hangs.
   */
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');

    const force = setTimeout(() => {
      logger.error('graceful shutdown timed out, forcing exit');
      process.exit(1);
    }, config.SHUTDOWN_TIMEOUT_MS);
    force.unref();

    server.close((err) => {
      if (err) logger.error({ err }, 'error closing http server');
      Promise.allSettled([db.end(), expiryQueue.close().then(() => closeRedis(redis))])
        .then(() => {
          logger.info('shutdown complete');
          process.exit(err ? 1 : 0);
        })
        .catch(() => process.exit(1));
    });
    server.closeIdleConnections();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

try {
  main();
} catch (err) {
  // The logger may not exist yet (e.g. invalid config), so use stderr directly.
  process.stderr.write(
    `Fatal startup error: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
}
