import { randomUUID } from 'node:crypto';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import request from 'supertest';
import { createApp } from '../../src/http/app';
import { processExpiryJob } from '../../src/jobs/process-expiry';
import { createTestDeps, resetDatabase } from '../helpers/deps';
import { createUsers, newKey, seedDemoEvent } from '../helpers/fixtures';

it('processes a delayed expiry job through BullMQ', async () => {
  const deps = createTestDeps({ HOLD_STRATEGY: 'redis' });
  const connection = new Redis(deps.config.REDIS_URL, { maxRetriesPerRequest: null });
  const queueName = `expiry-test-${randomUUID()}`;
  const queue = new Queue(queueName, { connection });
  const events = new QueueEvents(queueName, { connection });
  const worker = new Worker<{ bookingId?: string }>(
    queueName,
    (job) => processExpiryJob(deps.db, connection, job),
    { connection },
  );
  try {
    await events.waitUntilReady();
    await resetDatabase(deps.db);
    const { eventId, seatIds } = await seedDemoEvent(deps.db);
    const [user] = await createUsers(deps.db, deps.config, 1);
    const held = await request(createApp(deps))
      .post('/bookings')
      .set('authorization', user!.auth)
      .set('idempotency-key', newKey())
      .send({ eventId, seatIds: [seatIds[0]] });
    expect(held.status).toBe(201);
    await deps.db.query(
      `UPDATE bookings SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [held.body.id],
    );
    const job = await queue.add('expire', { bookingId: held.body.id }, { delay: 100 });
    await job.waitUntilFinished(events, 10_000);
    const { rows } = await deps.db.query(`SELECT status FROM bookings WHERE id = $1`, [
      held.body.id,
    ]);
    expect(rows[0].status).toBe('EXPIRED');
    expect(await deps.redis.get(`hold:{${eventId}}:${seatIds[0]}`)).toBeNull();
  } finally {
    await worker.close();
    await events.close();
    // This queue has a random name created exclusively by this test.
    await queue.obliterate({ force: true });
    await queue.close();
    await connection.quit();
    await deps.close();
  }
}, 20_000);
