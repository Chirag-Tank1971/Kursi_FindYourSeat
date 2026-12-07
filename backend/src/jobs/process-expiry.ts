import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { expireBooking, sweepExpired } from './sweep-expired';
import { processFakeRefunds } from './process-fake-refunds';

export async function processExpiryJob(
  db: Pool,
  redis: Redis,
  job: { name: string; data: { bookingId?: string } },
  fakePaymentsEnabled = false,
): Promise<void> {
  if (job.name === 'expire') {
    if (typeof job.data?.bookingId !== 'string') throw new Error('Invalid expiry job');
    await expireBooking(db, job.data.bookingId, redis);
    return;
  }
  if (job.name !== 'sweep') throw new Error(`Unknown job: ${job.name}`);
  let count: number;
  do {
    count = await sweepExpired(db, 100, redis);
  } while (count === 100);
  if (fakePaymentsEnabled) {
    do {
      count = await processFakeRefunds(db);
    } while (count === 20);
  }
}
