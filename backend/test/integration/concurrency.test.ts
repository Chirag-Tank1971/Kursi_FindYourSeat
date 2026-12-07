import type { Server } from 'node:http';
import request from 'supertest';
import { createApp } from '../../src/http/app';
import { PG } from '../../src/infra/pg-errors';
import { createTestDeps, resetDatabase, type TestDeps } from '../helpers/deps';
import { createUsers, newKey, seedDemoEvent, type TestUser } from '../helpers/fixtures';

/**
 * GUARANTEE 1: a seat is never sold twice, even under heavy concurrency.
 *
 * These tests fire real concurrent HTTP requests at a real server backed by
 * the real database (Supabase), so the races are genuine, not simulated.
 */
describe.each(['pg-lock', 'pg-insert', 'redis'] as const)('concurrency (%s)', (strategy) => {
  let deps: TestDeps;
  let server: Server;
  let eventId: string;
  let seatIds: string[];

  beforeAll(async () => {
    // A bigger pool than other tests: more requests inside the database at
    // the same moment = more real contention.
    deps = createTestDeps({ HOLD_STRATEGY: strategy, DB_POOL_MAX: 10 });
    server = createApp(deps).listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
  });
  beforeEach(async () => {
    await resetDatabase(deps.db);
    ({ eventId, seatIds } = await seedDemoEvent(deps.db));
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await deps.close();
  });

  const hold = (user: TestUser, seats: string[], key = newKey()) =>
    request(server)
      .post('/bookings')
      .set('authorization', user.auth)
      .set('idempotency-key', key)
      .send({ eventId, seatIds: seats });

  /** Fails the test if any seat has more than one active row, or a seat is in two live bookings. */
  async function assertNoDoubleBooking(): Promise<void> {
    const { rows } = await deps.db.query(
      `SELECT bs.seat_id, count(*) AS holders
       FROM booking_seats bs JOIN bookings b ON b.id = bs.booking_id
       WHERE bs.status = 'active' AND b.status IN ('HELD', 'PAYMENT_PENDING', 'CONFIRMED')
       GROUP BY bs.seat_id HAVING count(*) > 1`,
    );
    expect(rows).toEqual([]);
  }

  it('100 users race for the same seat: exactly 1 wins, 99 are told it is taken', async () => {
    const users = await createUsers(deps.db, deps.config, 100);
    const target = seatIds[0]!;

    const started = performance.now();
    const responses = await Promise.all(users.map((u) => hold(u, [target])));
    const elapsedMs = Math.round(performance.now() - started);

    const statuses = responses.map((r) => r.status);
    const winners = responses.filter((r) => r.status === 201);
    const losers = responses.filter((r) => r.status === 409);
    const loserCodes = new Set(losers.map((r) => r.body.error.code as string));

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(99);
    expect(statuses.filter((s) => s >= 500)).toEqual([]); // no crashes under contention
    // Losers either saw the seat taken, or gave up waiting for the lock (retryable).
    expect([...loserCodes].every((c) => c === 'SEAT_UNAVAILABLE' || c === 'SEAT_BUSY')).toBe(true);

    // The database agrees: one active row for that seat, one booking in total.
    const { rows } = await deps.db.query<{ n: string }>(
      `SELECT count(*) AS n FROM booking_seats WHERE seat_id = $1 AND status = 'active'`,
      [target],
    );
    expect(Number(rows[0]?.n)).toBe(1);
    const bookings = await deps.db.query(`SELECT id FROM bookings`);
    expect(bookings.rows).toHaveLength(1);
    await assertNoDoubleBooking();

    // Visible in the test output, useful for comparing A1 and A2.
    process.stdout.write(
      `    [${strategy}] 100 racers on 1 seat: ${elapsedMs} ms, loser codes: ${[...loserCodes].join(', ')}\n`,
    );
  });

  it('opposite-order multi-seat holds never deadlock and never both succeed', async () => {
    const users = await createUsers(deps.db, deps.config, 40);
    const [s1, s2] = [seatIds[10]!, seatIds[11]!];

    for (let round = 0; round < 20; round++) {
      const a = users[round * 2]!;
      const b = users[round * 2 + 1]!;
      // A asks for [s1, s2], B for [s2, s1]: the classic deadlock recipe.
      const [ra, rb] = await Promise.all([hold(a, [s1, s2]), hold(b, [s2, s1])]);

      const successes = [ra, rb].filter((r) => r.status === 201);
      expect(successes).toHaveLength(1);
      expect([ra.status, rb.status].filter((s) => s >= 500)).toEqual([]);

      // Free the seats for the next round.
      const winner = ra.status === 201 ? { response: ra, user: a } : { response: rb, user: b };
      const cancelled = await request(server)
        .delete(`/bookings/${winner.response.body.id}`)
        .set('authorization', winner.user.auth);
      expect(cancelled.status).toBe(200);
    }
  });

  it('overlapping holds are all-or-nothing: no booking ever gets only part of its seats', async () => {
    const users = await createUsers(deps.db, deps.config, 30);
    // Sliding windows over 12 seats: [0,1,2], [1,2,3], ... heavily overlapping.
    const requests = users.map((u, i) => hold(u, seatIds.slice(i % 10, (i % 10) + 3)));
    const responses = await Promise.all(requests);

    expect(responses.filter((r) => r.status >= 500)).toEqual([]);
    for (const res of responses.filter((r) => r.status === 201)) {
      expect(res.body.seats).toHaveLength(3); // got every seat it asked for
    }
    await assertNoDoubleBooking();
  });

  it('the same request retried concurrently (same Idempotency-Key) creates one booking', async () => {
    const [user] = await createUsers(deps.db, deps.config, 1);
    const key = newKey();
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => hold(user!, [seatIds[0]!], key)),
    );

    const ok = responses.filter((r) => r.status === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    // Every successful response describes the same booking.
    expect(new Set(ok.map((r) => r.body.id as string)).size).toBe(1);
    // Others (if any) were asked to retry, never given a different result.
    for (const r of responses.filter((x) => x.status !== 201)) {
      expect(r.body.error.code).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
    }
    const { rows } = await deps.db.query(`SELECT id FROM bookings`);
    expect(rows).toHaveLength(1);
  });
});

/**
 * The safety net on its own: even code that skips every application check
 * cannot create a second active hold, because the database refuses.
 */
describe('database safety net (partial unique index)', () => {
  let deps: TestDeps;

  beforeAll(() => {
    deps = createTestDeps();
  });
  afterAll(() => deps.close());

  it('rejects a second active row for the same seat, written directly with SQL', async () => {
    await resetDatabase(deps.db);
    const { eventId, seatIds } = await seedDemoEvent(deps.db);
    const [a, b] = await createUsers(deps.db, deps.config, 2);

    const insertBooking = async (userId: string) => {
      const { rows } = await deps.db.query<{ id: string }>(
        `INSERT INTO bookings (user_id, event_id, status, amount_paise, expires_at, hold_strategy)
         VALUES ($1, $2, 'HELD', 100, now() + interval '2 minutes', 'manual') RETURNING id`,
        [userId, eventId],
      );
      return rows[0]!.id;
    };
    const addSeat = (bookingId: string) =>
      deps.db.query(
        `INSERT INTO booking_seats (booking_id, seat_id, event_id) VALUES ($1, $2, $3)`,
        [bookingId, seatIds[0], eventId],
      );

    await addSeat(await insertBooking(a!.id));
    await expect(addSeat(await insertBooking(b!.id))).rejects.toMatchObject({
      code: PG.UNIQUE_VIOLATION,
      constraint: 'booking_seats_one_active',
    });
  });

  it('allows the seat again once the old row is released', async () => {
    await resetDatabase(deps.db);
    const { eventId, seatIds } = await seedDemoEvent(deps.db);
    const [a, b] = await createUsers(deps.db, deps.config, 2);
    const mk = async (userId: string) => {
      const { rows } = await deps.db.query<{ id: string }>(
        `INSERT INTO bookings (user_id, event_id, status, amount_paise, expires_at, hold_strategy)
         VALUES ($1, $2, 'HELD', 100, now() + interval '2 minutes', 'manual') RETURNING id`,
        [userId, eventId],
      );
      await deps.db.query(
        `INSERT INTO booking_seats (booking_id, seat_id, event_id) VALUES ($1, $2, $3)`,
        [rows[0]!.id, seatIds[0], eventId],
      );
    };
    await mk(a!.id);
    await deps.db.query(`UPDATE booking_seats SET status = 'released'`);
    await expect(mk(b!.id)).resolves.toBeUndefined();
  });
});
