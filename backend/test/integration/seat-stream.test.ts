import { get, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { createApp } from '../../src/http/app';
import { createTestDeps, resetDatabase } from '../helpers/deps';
import { createUsers, newKey, seedDemoEvent } from '../helpers/fixtures';

async function withTimeout(promise: Promise<void>, message: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

it('delivers seat invalidation across separate API instances', async () => {
  const deps = createTestDeps();
  const streamServer = createApp(deps).listen(0);
  const bookingServer = createApp(deps).listen(0);
  let response: IncomingMessage | undefined;
  try {
    await resetDatabase(deps.db);
    const { eventId, seatIds } = await seedDemoEvent(deps.db);
    const [user] = await createUsers(deps.db, deps.config, 1);
    const port = (streamServer.address() as AddressInfo).port;
    let resolveReady!: () => void;
    let resolveInvalidation!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const invalidation = new Promise<void>((resolve) => {
      resolveInvalidation = resolve;
    });
    const connection = get(`http://127.0.0.1:${port}/events/${eventId}/seats/stream`, (res) => {
      response = res;
      res.setEncoding('utf8');
      let text = '';
      res.on('data', (chunk: string) => {
        text += chunk;
        if (text.includes('event: resync')) resolveReady();
        if (text.includes('event: invalidate')) resolveInvalidation();
      });
    });
    try {
      await withTimeout(ready, 'stream did not connect');
      const held = await request(bookingServer)
        .post('/bookings')
        .set('authorization', user!.auth)
        .set('idempotency-key', newKey())
        .send({ eventId, seatIds: [seatIds[0]] });
      expect(held.status).toBe(201);
      await withTimeout(invalidation, 'seat update not delivered');
    } finally {
      connection.destroy();
      response?.destroy();
    }
  } finally {
    await Promise.all([
      new Promise<void>((resolve) => streamServer.close(() => resolve())),
      new Promise<void>((resolve) => bookingServer.close(() => resolve())),
    ]);
    await deps.close();
  }
}, 20_000);
