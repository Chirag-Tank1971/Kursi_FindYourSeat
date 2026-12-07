import request from 'supertest';
import { createApp } from '../../src/http/app';
import { createOrRecoverOrder } from '../../src/modules/payments/razorpay-order';
import { createTestDeps, resetDatabase } from '../helpers/deps';
import { createUsers, newKey, seedDemoEvent } from '../helpers/fixtures';

it('recovers an order after the provider response was lost without creating another order', async () => {
  const deps = createTestDeps();
  try {
    await resetDatabase(deps.db);
    const { eventId, seatIds } = await seedDemoEvent(deps.db);
    const [user] = await createUsers(deps.db, deps.config, 1);
    const held = await request(createApp(deps))
      .post('/bookings')
      .set('authorization', user!.auth)
      .set('idempotency-key', newKey())
      .send({ eventId, seatIds: [seatIds[0]] });
    expect(held.status).toBe(201);
    const remote = {
      id: 'order_test',
      receipt: held.body.id as string,
      amount: held.body.amountPaise as number,
      currency: held.body.currency as string,
    };
    const findOrder = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(remote);
    const createOrder = jest.fn().mockRejectedValueOnce(new Error('response lost'));
    const provider = { findOrder, createOrder };
    await expect(
      createOrRecoverOrder(deps.db, provider, user!.id, held.body.id as string),
    ).rejects.toMatchObject({ code: 'PAYMENT_PROVIDER_UNAVAILABLE' });
    const recovered = await createOrRecoverOrder(
      deps.db,
      provider,
      user!.id,
      held.body.id as string,
    );
    expect(recovered.id).toBe(remote.id);
    expect(createOrder).toHaveBeenCalledTimes(1);
    const row = await deps.db.query(`SELECT status, provider_order_id FROM payment_orders`);
    expect(row.rows[0]).toEqual({ status: 'CREATED', provider_order_id: remote.id });
  } finally {
    await deps.close();
  }
});

it('exposes retry-safe test orders only when explicitly enabled', async () => {
  const deps = createTestDeps({
    ENABLE_RAZORPAY_TEST_MODE: true,
    RAZORPAY_KEY_ID: 'rzp_test_example',
    RAZORPAY_KEY_SECRET: 'test-secret',
    RAZORPAY_WEBHOOK_SECRET: 'test-webhook-secret',
  });
  try {
    await resetDatabase(deps.db);
    const { eventId, seatIds } = await seedDemoEvent(deps.db);
    const [user] = await createUsers(deps.db, deps.config, 1);
    const held = await request(createApp(deps))
      .post('/bookings')
      .set('authorization', user!.auth)
      .set('idempotency-key', newKey())
      .send({ eventId, seatIds: [seatIds[0]] });
    expect(held.status).toBe(201);
    const remote = {
      id: 'order_test',
      receipt: held.body.id as string,
      amount: held.body.amountPaise as number,
      currency: held.body.currency as string,
    };
    const provider = {
      findOrder: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(remote),
      createOrder: jest.fn().mockRejectedValueOnce(new Error('response lost')),
    };
    const app = createApp({ ...deps, razorpayProvider: provider });
    const key = newKey();
    const pay = (id: string) =>
      request(app)
        .post(`/bookings/${id}/payment`)
        .set('authorization', user!.auth)
        .set('idempotency-key', key)
        .send({});
    expect((await pay(remote.receipt)).status).toBe(503);
    const recovered = await pay(remote.receipt);
    expect(recovered.status).toBe(200);
    expect(recovered.body.id).toBe(remote.id);
    const replay = await pay(remote.receipt);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect((await pay('00000000-0000-4000-8000-000000000001')).status).toBe(422);
    const prod = createApp({
      ...deps,
      config: { ...deps.config, NODE_ENV: 'production' },
      razorpayProvider: provider,
    });
    expect(
      (
        await request(prod)
          .post(`/bookings/${remote.receipt}/payment`)
          .set('authorization', user!.auth)
          .set('idempotency-key', newKey())
          .send({})
      ).status,
    ).toBe(404);
  } finally {
    await deps.close();
  }
});
