import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/http/app';
import { admitWaitingRoom } from '../../src/modules/waiting-room/waiting-room';
import { createTestDeps, resetDatabase } from '../helpers/deps';
import { createUsers, newKey } from '../helpers/fixtures';

it('rejects queue entry when the admission worker is disabled', async () => {
  const deps = createTestDeps({ ENABLE_WAITING_ROOM_WORKER: false });
  try {
    await resetDatabase(deps.db);
    const [user] = await createUsers(deps.db, deps.config, 1);
    const response = await request(createApp(deps))
      .post(`/events/${randomUUID()}/waiting-room/join`)
      .set('authorization', user!.auth);
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('WAITING_ROOM_UNAVAILABLE');
  } finally {
    await deps.close();
  }
});

it('admits users in order and enforces a user- and event-bound admission on holds', async () => {
  const deps = createTestDeps({ ENABLE_WAITING_ROOM_WORKER: true });
  try {
    await resetDatabase(deps.db);
    const eventId = randomUUID();
    const seatId = randomUUID();
    await deps.db.query(
      `INSERT INTO events (id, name, venue, starts_at, sale_opens_at, status, high_demand)
      VALUES ($1, 'High demand', 'Hall', now() + interval '1 day', now() - interval '1 day', 'on_sale', true)`,
      [eventId],
    );
    await deps.db.query(
      `INSERT INTO seats (id, event_id, section, row_label, seat_number, price_paise)
      VALUES ($1, $2, 'A', 'A', 1, 500)`,
      [seatId, eventId],
    );
    const [alice, bob] = await createUsers(deps.db, deps.config, 2);
    const app = createApp(deps);
    const join = (auth: string) =>
      request(app).post(`/events/${eventId}/waiting-room/join`).set('authorization', auth);
    const status = (auth: string) =>
      request(app).get(`/events/${eventId}/waiting-room/status`).set('authorization', auth);
    expect((await join(alice!.auth)).body.position).toBe(1);
    expect((await join(bob!.auth)).body.position).toBe(2);
    expect((await join(alice!.auth)).body.position).toBe(1);
    const hold = (auth: string, token?: string, key = newKey()) => {
      const call = request(app)
        .post('/bookings')
        .set('authorization', auth)
        .set('idempotency-key', key)
        .send({ eventId, seatIds: [seatId] });
      return token ? call.set('x-admission-token', token) : call;
    };
    const key = newKey();
    expect((await hold(alice!.auth, undefined, key)).status).toBe(403);
    expect(await admitWaitingRoom(deps.redis, eventId, 1, 1)).toBe(1);
    const admitted = await status(alice!.auth);
    expect(admitted.body.position).toBe(0);
    expect((await status(bob!.auth)).body.position).toBe(1);
    expect((await hold(bob!.auth, admitted.body.admissionToken as string)).status).toBe(403);
    expect((await hold(alice!.auth, admitted.body.admissionToken as string, key)).status).toBe(201);
    expect(await admitWaitingRoom(deps.redis, eventId, 1, 1)).toBe(0);
  } finally {
    await deps.close();
  }
});
