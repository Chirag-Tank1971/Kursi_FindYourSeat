import request from 'supertest';
import { createApp } from '../../src/http/app';
import { createTestDeps, resetDatabase, type TestDeps } from '../helpers/deps';
import { createUsers, newKey, seedDemoEvent, type TestUser } from '../helpers/fixtures';

describe.each(['pg-lock', 'pg-insert', 'redis'] as const)('bookings API (%s)', (strategy) => {
  let deps: TestDeps;
  let app: ReturnType<typeof createApp>;
  let eventId: string;
  let seatIds: string[];
  let alice: TestUser;
  let bob: TestUser;

  beforeAll(() => {
    deps = createTestDeps({ HOLD_STRATEGY: strategy });
    app = createApp(deps);
  });
  beforeEach(async () => {
    await resetDatabase(deps.db);
    ({ eventId, seatIds } = await seedDemoEvent(deps.db));
    [alice, bob] = (await createUsers(deps.db, deps.config, 2)) as [TestUser, TestUser];
  });
  afterAll(() => deps.close());

  const hold = (user: TestUser, seats: string[], key = newKey()) =>
    request(app)
      .post('/bookings')
      .set('authorization', user.auth)
      .set('idempotency-key', key)
      .send({ eventId, seatIds: seats });

  it('holds the seats and returns the booking', async () => {
    const res = await hold(alice, [seatIds[0]!, seatIds[1]!]);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      eventId,
      status: 'HELD',
      amountPaise: 2 * 499_900, // two section-A seats
      currency: 'INR',
      holdStrategy: strategy,
    });
    expect(res.body.seats.map((s: { id: string }) => s.id).sort()).toEqual(
      [seatIds[0], seatIds[1]].sort(),
    );
    // The hold lasts ~HOLD_DURATION_SECONDS (120 s), measured by the DB clock.
    const secondsLeft = (Date.parse(res.body.expiresAt) - Date.now()) / 1000;
    expect(secondsLeft).toBeGreaterThan(100);
    expect(secondsLeft).toBeLessThanOrEqual(125);
  });

  it('shows held seats on the seat map', async () => {
    await hold(alice, [seatIds[0]!]);
    const res = await request(app).get(`/events/${eventId}/seats`);
    expect(res.status).toBe(200);
    expect(res.body.seats).toHaveLength(500);
    const states = Object.fromEntries(
      res.body.seats.map((s: { id: string; state: string }) => [s.id, s.state]),
    );
    expect(states[seatIds[0]!]).toBe('held');
    expect(states[seatIds[1]!]).toBe('available');
  });

  it('hides draft (unpublished) events everywhere, including the seat map', async () => {
    await deps.db.query(`UPDATE events SET status = 'draft'`);
    expect((await request(app).get(`/events/${eventId}`)).status).toBe(404);
    expect((await request(app).get(`/events/${eventId}/seats`)).status).toBe(404);
    const list = await request(app).get('/events');
    expect(list.body.events).toEqual([]);
  });

  it('rejects a seat that is already held (all-or-nothing: no partial hold)', async () => {
    await hold(alice, [seatIds[1]!]);
    const res = await hold(bob, [seatIds[0]!, seatIds[1]!]);
    expect(res.status).toBe(409);
    if (strategy === 'redis') expect(res.body.error.code).toBe('SEAT_BUSY');
    else
      expect(res.body.error).toMatchObject({
        code: 'SEAT_UNAVAILABLE',
        details: { seatIds: [seatIds[1]] },
      });
    // seat 0 was free, but must NOT have been held for bob.
    const { rows } = await deps.db.query(
      `SELECT 1 FROM booking_seats WHERE seat_id = $1 AND status = 'active'`,
      [seatIds[0]],
    );
    expect(rows).toHaveLength(0);
  });

  it('lets a user hold only one booking per event at a time', async () => {
    await hold(alice, [seatIds[0]!]);
    const res = await hold(alice, [seatIds[5]!]);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ACTIVE_BOOKING_EXISTS');
  });

  it('enforces the per-booking seat limit', async () => {
    const res = await hold(alice, seatIds.slice(0, 7)); // max is 6
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOO_MANY_SEATS');
  });

  it('rejects seats that do not belong to the event', async () => {
    const fake = '00000000-0000-4000-8000-00000000abcd';
    const res = await hold(alice, [seatIds[0]!, fake]);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'INVALID_SEATS', details: { seatIds: [fake] } });
  });

  it('rejects duplicate seat ids and unknown fields', async () => {
    const dup = await hold(alice, [seatIds[0]!, seatIds[0]!]);
    expect(dup.status).toBe(400);
    const extra = await request(app)
      .post('/bookings')
      .set('authorization', alice.auth)
      .set('idempotency-key', newKey())
      .send({ eventId, seatIds: [seatIds[0]], pricePaise: 1 });
    expect(extra.status).toBe(400);
  });

  it('refuses holds when the sale is not open', async () => {
    await deps.db.query(`UPDATE events SET sale_opens_at = now() + interval '1 day'`);
    const res = await hold(alice, [seatIds[0]!]);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SALE_NOT_OPEN');
  });

  describe('expiry (guarantee 2)', () => {
    const expireAllHolds = () =>
      deps.db.query(`UPDATE bookings SET expires_at = now() - interval '1 second'`);

    it('an overdue hold shows as EXPIRED and its seat as available, even before cleanup', async () => {
      const held = await hold(alice, [seatIds[0]!]);
      await expireAllHolds();

      const booking = await request(app)
        .get(`/bookings/${held.body.id}`)
        .set('authorization', alice.auth);
      expect(booking.body.status).toBe('EXPIRED');

      const map = await request(app).get(`/events/${eventId}/seats`);
      const seat = map.body.seats.find((s: { id: string }) => s.id === seatIds[0]);
      expect(seat.state).toBe('available');
    });

    it('another user can take a seat whose hold expired (lazy expiry releases it)', async () => {
      const first = await hold(alice, [seatIds[0]!]);
      await expireAllHolds();

      const second = await hold(bob, [seatIds[0]!]);
      expect(second.status).toBe(201);

      const { rows } = await deps.db.query<{ status: string }>(
        `SELECT status FROM bookings WHERE id = $1`,
        [first.body.id],
      );
      expect(rows[0]?.status).toBe('EXPIRED'); // really transitioned, not just hidden
    });

    it('the same user can hold again after their own hold expired', async () => {
      await hold(alice, [seatIds[0]!]);
      await expireAllHolds();
      const res = await hold(alice, [seatIds[3]!]);
      expect(res.status).toBe(201);
    });
  });

  describe('cancel', () => {
    it('releases the seats immediately', async () => {
      const held = await hold(alice, [seatIds[0]!]);
      const res = await request(app)
        .delete(`/bookings/${held.body.id}`)
        .set('authorization', alice.auth);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('CANCELLED');

      expect((await hold(bob, [seatIds[0]!])).status).toBe(201);
    });

    it('is idempotent: cancelling twice returns the cancelled booking', async () => {
      const held = await hold(alice, [seatIds[0]!]);
      const url = `/bookings/${held.body.id}`;
      await request(app).delete(url).set('authorization', alice.auth);
      const again = await request(app).delete(url).set('authorization', alice.auth);
      expect(again.status).toBe(200);
      expect(again.body.status).toBe('CANCELLED');
    });

    it("another user's booking looks like it does not exist", async () => {
      const held = await hold(alice, [seatIds[0]!]);
      const get = await request(app)
        .get(`/bookings/${held.body.id}`)
        .set('authorization', bob.auth);
      expect(get.status).toBe(404);
      const del = await request(app)
        .delete(`/bookings/${held.body.id}`)
        .set('authorization', bob.auth);
      expect(del.status).toBe(404);
    });
  });

  describe('idempotency (guarantee 3)', () => {
    it('requires an Idempotency-Key header', async () => {
      const res = await request(app)
        .post('/bookings')
        .set('authorization', alice.auth)
        .send({ eventId, seatIds: [seatIds[0]] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    });

    it('a retried request returns the SAME booking and creates nothing new', async () => {
      const key = newKey();
      const first = await hold(alice, [seatIds[0]!], key);
      const retry = await hold(alice, [seatIds[0]!], key);

      expect(retry.status).toBe(201);
      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect(retry.body.id).toBe(first.body.id);
      const { rows } = await deps.db.query(`SELECT id FROM bookings`);
      expect(rows).toHaveLength(1);
    });

    it('also replays a final error (the retry does not get a different answer)', async () => {
      const existing = await hold(alice, [seatIds[0]!]);
      const key = newKey();
      const first = await hold(alice, [seatIds[1]!], key);
      await request(app).delete(`/bookings/${existing.body.id}`).set('authorization', alice.auth);
      // ...but a retry of the SAME request must get the same answer.
      const retry = await hold(alice, [seatIds[1]!], key);
      expect(first.status).toBe(409);
      expect(retry.status).toBe(409);
      expect(retry.body).toEqual(first.body);
    });

    it('rejects reusing a key for a different request', async () => {
      const key = newKey();
      await hold(alice, [seatIds[0]!], key);
      const res = await hold(alice, [seatIds[1]!], key);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('keys are per user: two users may use the same key', async () => {
      const key = newKey();
      expect((await hold(alice, [seatIds[0]!], key)).status).toBe(201);
      expect((await hold(bob, [seatIds[1]!], key)).status).toBe(201);
    });
  });
});
