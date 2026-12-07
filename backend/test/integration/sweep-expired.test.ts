import request from 'supertest';
import { createApp } from '../../src/http/app';
import { expireBooking, sweepExpired } from '../../src/jobs/sweep-expired';
import { createTestDeps, resetDatabase, type TestDeps } from '../helpers/deps';
import { createUsers, newKey, seedDemoEvent } from '../helpers/fixtures';

describe('expiry sweeper', () => {
  let deps: TestDeps;
  beforeAll(() => {
    deps = createTestDeps();
  });
  afterAll(() => deps.close());

  it('expires overdue holds and makes their seats available for another user', async () => {
    await resetDatabase(deps.db);
    const { eventId, seatIds } = await seedDemoEvent(deps.db);
    const [alice, bob] = await createUsers(deps.db, deps.config, 2);
    const app = createApp(deps);
    const hold = (auth: string) =>
      request(app)
        .post('/bookings')
        .set('authorization', auth)
        .set('idempotency-key', newKey())
        .send({ eventId, seatIds: [seatIds[0]] });
    const first = await hold(alice!.auth);
    expect(first.status).toBe(201);
    expect(await expireBooking(deps.db, first.body.id)).toBe(false);
    await deps.db.query(
      `UPDATE bookings SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [first.body.id],
    );
    expect(await sweepExpired(deps.db)).toBe(1);
    expect(await sweepExpired(deps.db)).toBe(0);
    const booking = await deps.db.query('SELECT status FROM bookings WHERE id = $1', [
      first.body.id,
    ]);
    expect(booking.rows[0].status).toBe('EXPIRED');
    expect((await hold(bob!.auth)).status).toBe(201);
  });
});
