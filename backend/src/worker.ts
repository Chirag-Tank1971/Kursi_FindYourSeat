import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { loadConfig } from './config/env';
import { createPool } from './infra/db';
import { createLogger } from './infra/logger';
import { sweepExpired } from './jobs/sweep-expired';
import { processExpiryJob } from './jobs/process-expiry';
import { runPaymentMaintenance } from './jobs/payment-maintenance';
import { RazorpayProvider } from './modules/payments/razorpay.provider';
import { admitWaitingRooms } from './jobs/admit-waiting-room';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);
  const db = createPool(config, logger);
  // BullMQ workers require unlimited retries for their blocking connection.
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  connection.on('error', (err) => logger.error({ err }, 'worker Redis error'));
  const queue = new Queue('expiry', { connection });
  const paymentProvider =
    config.ENABLE_RAZORPAY_TEST_MODE && config.RAZORPAY_KEY_ID && config.RAZORPAY_KEY_SECRET
      ? new RazorpayProvider(config.RAZORPAY_KEY_ID, config.RAZORPAY_KEY_SECRET)
      : undefined;
  queue.on('error', (err) => logger.error({ err }, 'expiry queue error'));
  const worker = new Worker<{ bookingId?: string }>(
    'expiry',
    async (job) => {
      if (job.name === 'payment-maintenance') {
        if (paymentProvider) await runPaymentMaintenance(db, paymentProvider, logger);
        return;
      }
      if (job.name === 'waiting-room-admit') {
        if (config.ENABLE_WAITING_ROOM_WORKER)
          await admitWaitingRooms(
            db,
            connection,
            config.WAITING_ROOM_ADMIT_PER_SECOND,
            config.WAITING_ROOM_MAX_ACTIVE,
          );
        return;
      }
      await processExpiryJob(
        db,
        connection,
        job,
        config.ENABLE_FAKE_PAYMENTS &&
          (config.NODE_ENV !== 'production' || config.ENABLE_DEMO_MODE),
      );
    },
    { connection },
  );
  worker.on('error', (err) => logger.error({ err }, 'expiry worker error'));
  worker.on('failed', (job, err) => logger.error({ err, jobId: job?.id }, 'expiry sweep failed'));
  await queue.upsertJobScheduler(
    'expiry-sweeper',
    { every: 60_000 },
    {
      name: 'sweep',
      data: {},
      opts: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    },
  );
  if (paymentProvider) {
    await queue.upsertJobScheduler(
      'payment-maintenance',
      { every: 60_000 },
      {
        name: 'payment-maintenance',
        data: {},
        opts: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      },
    );
  }
  if (config.ENABLE_WAITING_ROOM_WORKER) {
    await queue.upsertJobScheduler(
      'waiting-room-admit',
      { every: 1000 },
      {
        name: 'waiting-room-admit',
        data: {},
        opts: { removeOnComplete: 10, removeOnFail: 100 },
      },
    );
  }
  // Sweep immediately after a restart instead of waiting for the next interval.
  await sweepExpired(db, 100, connection);
  logger.info('expiry worker started');
  const shutdown = async () => {
    await worker.close();
    await queue.close();
    await connection.quit();
    await db.end();
  };
  process.once('SIGTERM', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
}

void main().catch((err: unknown) => {
  process.stderr.write(
    `Worker startup failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
