import { get, type ClientRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { createApp } from '../../src/http/app';
import { PARTY_COLORS, partyKey } from '../../src/modules/party/party';
import { createTestDeps, resetDatabase } from '../helpers/deps';
import { createUsers, seedDemoEvent } from '../helpers/fixtures';

const PARTY = 'test-party-0123456789abcdef';

/** Collects the `party` snapshots a stream delivers. */
function watch(port: number, eventId: string) {
  const snapshots: { name: string; color: string; picks: string[]; looking: string | null }[][] =
    [];
  let response: IncomingMessage | undefined;
  let waiters: (() => void)[] = [];
  const connection: ClientRequest = get(
    `http://127.0.0.1:${port}/events/${eventId}/parties/${PARTY}/stream`,
    (res) => {
      response = res;
      res.setEncoding('utf8');
      let buffer = '';
      res.on('data', (chunk: string) => {
        buffer += chunk;
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const message = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = message.split('\n').find((line) => line.startsWith('data: '));
          if (message.includes('event: party') && data) {
            snapshots.push(JSON.parse(data.slice(6)));
            waiters.forEach((wake) => wake());
            waiters = [];
          }
        }
      });
    },
  );
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error('party snapshot not delivered');
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, 200);
      });
    }
  };
  return {
    snapshots,
    until,
    close: () => {
      connection.destroy();
      response?.destroy();
    },
  };
}

it('shares picks and cursors live, keeps colours, and forgets members who leave', async () => {
  const deps = createTestDeps();
  const server = createApp(deps).listen(0);
  const port = (server.address() as AddressInfo).port;
  const app = createApp(deps);
  try {
    await resetDatabase(deps.db);
    const { eventId, seatIds } = await seedDemoEvent(deps.db);
    await deps.redis.del(partyKey(eventId, PARTY));
    const [priya, sam] = await createUsers(deps.db, deps.config, 2, 'friend');

    const stream = watch(port, eventId);
    try {
      // An empty party first, straight after connecting.
      await stream.until(() => stream.snapshots.length >= 1);
      expect(stream.snapshots[0]).toEqual([]);

      const joined = await request(app)
        .post(`/events/${eventId}/parties/${PARTY}/presence`)
        .set('authorization', priya!.auth)
        .send({ picks: [seatIds[0]], looking: seatIds[1] });
      expect(joined.status).toBe(200);
      expect(joined.body.members[0]).toMatchObject({
        name: 'friend-0',
        color: PARTY_COLORS[0],
        picks: [seatIds[0]],
        looking: seatIds[1],
      });

      await request(app)
        .post(`/events/${eventId}/parties/${PARTY}/presence`)
        .set('authorization', sam!.auth)
        .send({ picks: [], looking: null })
        .expect(200);

      // The stream (another API instance) hears both, each in their own colour.
      await stream.until(() => stream.snapshots.at(-1)?.length === 2);
      const both = stream.snapshots.at(-1)!;
      expect(both.map((m) => m.name)).toEqual(['friend-0', 'friend-1']);
      expect(both.map((m) => m.color)).toEqual([PARTY_COLORS[0], PARTY_COLORS[1]]);

      // Priya moves on: same colour, new picks.
      await request(app)
        .post(`/events/${eventId}/parties/${PARTY}/presence`)
        .set('authorization', priya!.auth)
        .send({ picks: [seatIds[2], seatIds[3]], looking: null })
        .expect(200);
      await stream.until(() => stream.snapshots.at(-1)?.[0]?.picks.length === 2);
      expect(stream.snapshots.at(-1)![0]!.color).toBe(PARTY_COLORS[0]);

      // Sam leaves.
      await request(app)
        .delete(`/events/${eventId}/parties/${PARTY}/presence`)
        .set('authorization', sam!.auth)
        .expect(204);
      await stream.until(() => stream.snapshots.at(-1)?.length === 1);
      expect(stream.snapshots.at(-1)![0]!.name).toBe('friend-0');
    } finally {
      stream.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await deps.close();
  }
}, 20_000);

it('needs a signed-in user to join, and validates what is sent', async () => {
  const deps = createTestDeps();
  const app = createApp(deps);
  try {
    await resetDatabase(deps.db);
    const { eventId } = await seedDemoEvent(deps.db);
    const [user] = await createUsers(deps.db, deps.config, 1);
    await request(app)
      .post(`/events/${eventId}/parties/${PARTY}/presence`)
      .send({ picks: [], looking: null })
      .expect(401);
    await request(app)
      .post(`/events/${eventId}/parties/short/presence`)
      .set('authorization', user!.auth)
      .send({ picks: [], looking: null })
      .expect(400);
    await request(app)
      .post(`/events/${eventId}/parties/${PARTY}/presence`)
      .set('authorization', user!.auth)
      .send({ picks: Array.from({ length: 20 }, (_, i) => `seat-${i}`), looking: null })
      .expect(400);
    await request(app)
      .post(`/events/00000000-0000-4000-8000-000000000000/parties/${PARTY}/presence`)
      .set('authorization', user!.auth)
      .send({ picks: [], looking: null })
      .expect(404);
  } finally {
    await deps.close();
  }
});
