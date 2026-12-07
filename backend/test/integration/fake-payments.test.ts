import request from 'supertest';
import { createApp } from '../../src/http/app';
import { createTestDeps, resetDatabase, type TestDeps } from '../helpers/deps';
import { createUsers, newKey, seedDemoEvent, type TestUser } from '../helpers/fixtures';

describe('local fake payment flow', () => {
  let deps: TestDeps;
  let eventId: string;
  let seatIds: string[];
  let user: TestUser;
  beforeAll(() => {
    deps = createTestDeps({ ENABLE_FAKE_PAYMENTS: true });
  });
  beforeEach(async () => {
    await resetDatabase(deps.db);
    ({ eventId, seatIds } = await seedDemoEvent(deps.db));
    [user] = (await createUsers(deps.db, deps.config, 1)) as [TestUser];
  });
  afterAll(() => deps.close());

  it('allows a failed attempt followed by a capture, with idempotent order creation', async () => {
    const app = createApp(deps);
    const hold = await request(app)
      .post('/bookings')
      .set('authorization', user.auth)
      .set('idempotency-key', newKey())
      .send({ eventId, seatIds: [seatIds[0]] });
    expect(hold.status).toBe(201);
    const key = newKey();
    const start = () =>
      request(app)
        .post(`/bookings/${hold.body.id}/payment`)
        .set('authorization', user.auth)
        .set('idempotency-key', key)
        .send({});
    const order = await start();
    expect(order.status).toBe(200);
    expect(order.body.amountPaise).toBe(hold.body.amountPaise);
    expect((await start()).body.orderId).toBe(order.body.orderId);
    const checkout = (outcome: string, checkoutKey = newKey()) =>
      request(app)
        .post(`/dev/fake-checkout/${order.body.orderId}`)
        .set('authorization', user.auth)
        .set('idempotency-key', checkoutKey)
        .send({ outcome });
    expect((await checkout('failed')).status).toBe(200);
    expect(
      (await request(app).get(`/bookings/${hold.body.id}`).set('authorization', user.auth)).body
        .status,
    ).toBe('PAYMENT_PENDING');
    const captureKey = newKey();
    const capture = await checkout('captured', captureKey);
    expect(capture.status).toBe(200);
    expect((await checkout('captured', captureKey)).body.paymentId).toBe(capture.body.paymentId);
    expect(
      (await request(app).get(`/bookings/${hold.body.id}`).set('authorization', user.auth)).body
        .status,
    ).toBe('CONFIRMED');
    expect((await checkout('captured')).status).toBe(409);
  });

  it('never exposes fake payment routes in production or without opt-in', async () => {
    for (const config of [
      { ...deps.config, ENABLE_FAKE_PAYMENTS: false },
      { ...deps.config, NODE_ENV: 'production' as const },
    ]) {
      const response = await request(createApp({ ...deps, config }))
        .post('/dev/fake-checkout/test')
        .send({ outcome: 'captured' });
      expect(response.status).toBe(404);
    }
  });

  it('rejects payment for an expired hold and hides another user’s booking', async () => {
    const app = createApp(deps);
    const hold = await request(app)
      .post('/bookings')
      .set('authorization', user.auth)
      .set('idempotency-key', newKey())
      .send({ eventId, seatIds: [seatIds[0]] });
    const [other] = await createUsers(deps.db, deps.config, 1, 'other');
    const attempt = (auth: string) =>
      request(app)
        .post(`/bookings/${hold.body.id}/payment`)
        .set('authorization', auth)
        .set('idempotency-key', newKey())
        .send({});
    expect((await attempt(other!.auth)).status).toBe(404);
    await deps.db.query(
      `UPDATE bookings SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [hold.body.id],
    );
    expect((await attempt(user.auth)).status).toBe(409);
  });

  it('rechecks the deadline after waiting for the booking lock', async () => {
    const app = createApp(deps);
    const hold = await request(app)
      .post('/bookings')
      .set('authorization', user.auth)
      .set('idempotency-key', newKey())
      .send({ eventId, seatIds: [seatIds[0]] });
    const client = await deps.db.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE bookings SET expires_at = clock_timestamp() + interval '700 milliseconds' WHERE id = $1`,
        [hold.body.id],
      );
      const response = request(app)
        .post(`/bookings/${hold.body.id}/payment`)
        .set('authorization', user.auth)
        .set('idempotency-key', newKey())
        .send({})
        .then((value) => value);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await client.query('COMMIT');
      expect((await response).status).toBe(409);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
