import request from 'supertest';
import { createApp } from '../../src/http/app';
import { expireBooking } from '../../src/jobs/sweep-expired';
import { releaseRedisHold } from '../../src/modules/bookings/hold-strategies/redis';
import { createTestDeps, resetDatabase, type TestDeps } from '../helpers/deps';
import { createUsers, newKey, seedDemoEvent, type TestUser } from '../helpers/fixtures';

describe('Redis hold strategy', () => {
  let deps: TestDeps;
  let eventId: string;
  let seatIds: string[];
  let users: TestUser[];
  beforeAll(() => {
    deps = createTestDeps({ HOLD_STRATEGY: 'redis' });
  });
  beforeEach(async () => {
    await resetDatabase(deps.db);
    ({ eventId, seatIds } = await seedDemoEvent(deps.db));
    users = await createUsers(deps.db, deps.config, 100);
  });
  afterAll(() => deps.close());
  const hold = (user: TestUser, seats: string[]) =>
    request(createApp(deps))
      .post('/bookings')
      .set('authorization', user.auth)
      .set('idempotency-key', newKey())
      .send({ eventId, seatIds: seats });
  const key = (seatId: string) => `hold:{${eventId}}:${seatId}`;

  it('permits only one winner among 100 requests for one seat', async () => {
    const results = await Promise.all(users.map((user) => hold(user, [seatIds[0]!])));
    expect(results.filter((result) => result.status === 201)).toHaveLength(1);
    expect(results.filter((result) => result.status === 409)).toHaveLength(99);
    const { rows } = await deps.db.query(
      `SELECT count(*)::int AS count FROM booking_seats WHERE seat_id = $1 AND status = 'active'`,
      [seatIds[0]],
    );
    expect(rows[0].count).toBe(1);
  });

  it('releases owned keys on cancellation and expiry', async () => {
    const first = await hold(users[0]!, [seatIds[0]!]);
    expect(first.status).toBe(201);
    expect(await deps.redis.get(key(seatIds[0]!))).toBe(first.body.id);
    expect(
      (
        await request(createApp(deps))
          .delete(`/bookings/${first.body.id}`)
          .set('authorization', users[0]!.auth)
      ).status,
    ).toBe(200);
    expect(await deps.redis.get(key(seatIds[0]!))).toBeNull();
    const second = await hold(users[1]!, [seatIds[0]!]);
    expect(second.status).toBe(201);
    await deps.db.query(
      `UPDATE bookings SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [second.body.id],
    );
    expect(await expireBooking(deps.db, second.body.id, deps.redis)).toBe(true);
    expect(await deps.redis.get(key(seatIds[0]!))).toBeNull();
  });

  it('uses PostgreSQL as the safety net when a Redis hold disappears', async () => {
    expect((await hold(users[0]!, [seatIds[0]!])).status).toBe(201);
    await deps.redis.del(key(seatIds[0]!));
    const second = await hold(users[1]!, [seatIds[0]!, seatIds[1]!]);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('SEAT_UNAVAILABLE');
    expect(await deps.redis.get(key(seatIds[1]!))).toBeNull();
  });

  it('does not reserve any free seats when a multi-seat request conflicts', async () => {
    expect((await hold(users[0]!, [seatIds[0]!])).status).toBe(201);
    const result = await hold(users[1]!, [seatIds[0]!, seatIds[1]!]);
    expect(result.status).toBe(409);
    expect(await deps.redis.get(key(seatIds[1]!))).toBeNull();
  });

  it('fails closed when Redis is unavailable', async () => {
    const command = jest.spyOn(deps.redis, 'eval').mockRejectedValueOnce(new Error('Redis down'));
    try {
      const result = await hold(users[0]!, [seatIds[0]!]);
      expect(result.status).toBe(503);
      expect(result.body.error.code).toBe('REDIS_UNAVAILABLE');
    } finally {
      command.mockRestore();
    }
  });

  it('does not delete a reservation belonging to a different booking', async () => {
    const result = await hold(users[0]!, [seatIds[0]!]);
    expect(result.status).toBe(201);
    await releaseRedisHold(deps.redis, eventId, [seatIds[0]!], 'not-the-owner');
    expect(await deps.redis.get(key(seatIds[0]!))).toBe(result.body.id);
  });

  it('compensates Redis when PostgreSQL rejects a second active booking', async () => {
    expect((await hold(users[0]!, [seatIds[0]!])).status).toBe(201);
    const rejected = await hold(users[0]!, [seatIds[1]!]);
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('ACTIVE_BOOKING_EXISTS');
    expect(await deps.redis.get(key(seatIds[1]!))).toBeNull();
  });
});
