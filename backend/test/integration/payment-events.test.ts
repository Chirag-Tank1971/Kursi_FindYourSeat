import request from 'supertest';
import { createApp } from '../../src/http/app';
import { withTransaction } from '../../src/infra/transaction';
import { processPaymentEvent, type PaymentEvent } from '../../src/modules/payments/process-event';
import { processFakeRefunds } from '../../src/jobs/process-fake-refunds';
import { sweepExpired } from '../../src/jobs/sweep-expired';
import { processRazorpayRefund } from '../../src/jobs/process-razorpay-refund';
import { createTestDeps, resetDatabase, type TestDeps } from '../helpers/deps';
import { createUsers, newKey, seedDemoEvent } from '../helpers/fixtures';

describe('payment event processing', () => {
  let deps: TestDeps;
  beforeAll(() => {
    deps = createTestDeps({ ENABLE_FAKE_PAYMENTS: true });
  });
  beforeEach(() => resetDatabase(deps.db));
  afterAll(() => deps.close());

  async function setup() {
    const app = createApp(deps);
    const { eventId, seatIds } = await seedDemoEvent(deps.db);
    const [alice, bob] = await createUsers(deps.db, deps.config, 2);
    const hold = (auth: string) =>
      request(app)
        .post('/bookings')
        .set('authorization', auth)
        .set('idempotency-key', newKey())
        .send({ eventId, seatIds: [seatIds[0]] });
    const booking = await hold(alice!.auth);
    const order = await request(app)
      .post(`/bookings/${booking.body.id}/payment`)
      .set('authorization', alice!.auth)
      .set('idempotency-key', newKey())
      .send({});
    expect(order.status).toBe(200);
    const event: PaymentEvent = {
      provider: 'fake',
      eventId: newKey(),
      paymentId: newKey(),
      orderId: order.body.orderId,
      outcome: 'captured',
      amountPaise: order.body.amountPaise,
      currency: order.body.currency,
    };
    const process = (input: PaymentEvent) =>
      withTransaction(deps.db, (tx) => processPaymentEvent(tx, input));
    return { booking, event, process, hold, bob: bob! };
  }

  it('deduplicates events and payment identities atomically', async () => {
    const { booking, event, process } = await setup();
    expect((await process(event)).duplicate).toBe(false);
    expect((await process(event)).duplicate).toBe(true);
    expect((await process({ ...event, eventId: newKey() })).duplicate).toBe(true);
    const { rows } = await deps.db.query(`SELECT status FROM bookings WHERE id = $1`, [
      booking.body.id,
    ]);
    expect(rows[0].status).toBe('CONFIRMED');
    const payments = await deps.db.query(`SELECT id FROM payments`);
    expect(payments.rows).toHaveLength(1);
  });

  it('rolls back the dedupe marker when amount validation fails', async () => {
    const { event, process } = await setup();
    await expect(process({ ...event, amountPaise: 1 })).rejects.toMatchObject({
      code: 'PAYMENT_MISMATCH',
    });
    expect((await process(event)).duplicate).toBe(false);
  });

  it('retries an event after the business transaction crashes', async () => {
    const { event, process } = await setup();
    await expect(
      withTransaction(deps.db, async (tx) => {
        await processPaymentEvent(tx, event);
        throw new Error('injected failure');
      }),
    ).rejects.toThrow('injected failure');
    expect((await process(event)).duplicate).toBe(false);
  });

  it('creates a refund intent when a late captured seat has been resold', async () => {
    const { booking, event, process, hold, bob } = await setup();
    await deps.db.query(
      `UPDATE bookings SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [booking.body.id],
    );
    expect((await hold(bob.auth)).status).toBe(201);
    await process(event);
    const bookingRow = await deps.db.query(`SELECT status FROM bookings WHERE id = $1`, [
      booking.body.id,
    ]);
    expect(bookingRow.rows[0].status).toBe('REFUND_PENDING');
    const refunds = await deps.db.query(`SELECT status FROM refunds`);
    expect(refunds.rows[0].status).toBe('PENDING');
    const outbox = await deps.db.query(`SELECT type FROM outbox WHERE type = 'refund.requested'`);
    expect(outbox.rows).toHaveLength(1);
    expect(await processFakeRefunds(deps.db)).toBe(1);
    expect(await processFakeRefunds(deps.db)).toBe(0);
    expect((await deps.db.query(`SELECT status FROM refunds`)).rows[0].status).toBe('PROCESSED');
    expect(
      (await deps.db.query(`SELECT status FROM bookings WHERE id = $1`, [booking.body.id])).rows[0]
        .status,
    ).toBe('REFUNDED');
  });

  it('reconfirms a late payment when the original seat remains free', async () => {
    const { booking, event, process } = await setup();
    await deps.db.query(
      `UPDATE bookings SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [booking.body.id],
    );
    await process(event);
    const result = await deps.db.query(`SELECT status FROM bookings WHERE id = $1`, [
      booking.body.id,
    ]);
    expect(result.rows[0].status).toBe('CONFIRMED');
    expect((await deps.db.query(`SELECT id FROM refunds`)).rows).toHaveLength(0);
  });

  it('requests a refund for a second captured payment', async () => {
    const { event, process } = await setup();
    await process(event);
    await process({ ...event, eventId: newKey(), paymentId: newKey() });
    const refunds = await deps.db.query(`SELECT reason FROM refunds`);
    expect(refunds.rows).toEqual([{ reason: 'duplicate_payment' }]);
  });

  it('keeps the booking consistent when expiry races a capture', async () => {
    const { booking, event, process } = await setup();
    await deps.db.query(
      `UPDATE bookings SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [booking.body.id],
    );
    await Promise.all([process(event), sweepExpired(deps.db)]);
    const result = await deps.db.query(
      `SELECT b.status, count(*) FILTER (WHERE bs.status = 'active')::int AS seats
      FROM bookings b JOIN booking_seats bs ON bs.booking_id = b.id WHERE b.id = $1 GROUP BY b.id`,
      [booking.body.id],
    );
    expect(result.rows[0]).toEqual({ status: 'CONFIRMED', seats: 1 });
  });

  it('retries provider refunds with the same durable idempotency key', async () => {
    const { event, process, booking } = await setup();
    await deps.db.query(`UPDATE payment_orders SET provider = 'razorpay' WHERE booking_id = $1`, [
      booking.body.id,
    ]);
    const captured: PaymentEvent = { ...event, provider: 'razorpay' };
    await process(captured);
    await process({ ...captured, eventId: newKey(), paymentId: newKey() });
    const refund = jest
      .fn()
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockImplementation((paymentId: string, amount: number) =>
        Promise.resolve({
          id: 'refund_123',
          payment_id: paymentId,
          amount,
          status: 'processed' as const,
        }),
      );
    await expect(processRazorpayRefund(deps.db, { refund })).rejects.toThrow('network timeout');
    await deps.db.query(
      `UPDATE outbox SET next_attempt_at = now() WHERE type = 'refund.requested'`,
    );
    expect(await processRazorpayRefund(deps.db, { refund })).toBe(true);
    expect(refund.mock.calls[0]?.[2]).toBe(refund.mock.calls[1]?.[2]);
    expect((await deps.db.query(`SELECT status FROM refunds`)).rows[0].status).toBe('PROCESSED');
    expect(await processRazorpayRefund(deps.db, { refund })).toBe(false);
  });
});
