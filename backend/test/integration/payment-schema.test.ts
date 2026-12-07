import { createTestDeps, resetDatabase, type TestDeps } from '../helpers/deps';
import { createUsers, seedDemoEvent } from '../helpers/fixtures';

describe('payment schema', () => {
  let deps: TestDeps;
  beforeAll(() => {
    deps = createTestDeps();
  });
  beforeEach(() => resetDatabase(deps.db));
  afterAll(() => deps.close());

  it('enforces provider-scoped identity and order-provider consistency', async () => {
    const { eventId } = await seedDemoEvent(deps.db);
    const [user] = await createUsers(deps.db, deps.config, 1);
    const booking = await deps.db.query<{ id: string }>(
      `INSERT INTO bookings (user_id, event_id, status, amount_paise, expires_at, hold_strategy)
       VALUES ($1, $2, 'HELD', 500, now() + interval '2 minutes', 'pg-lock') RETURNING id`,
      [user!.id, eventId],
    );
    const order = await deps.db.query<{ id: string }>(
      `INSERT INTO payment_orders (booking_id, provider, provider_order_id, receipt, status, amount_paise, currency)
       VALUES ($1, 'fake', 'order-1', 'receipt-1', 'CREATED', 500, 'INR') RETURNING id`,
      [booking.rows[0]!.id],
    );
    const insert = (provider: string) =>
      deps.db.query(
        `INSERT INTO payments (order_id, provider, provider_payment_id, status, amount_paise, currency)
       VALUES ($1, $2, 'payment-1', 'CAPTURED', 500, 'INR')`,
        [order.rows[0]!.id, provider],
      );
    await insert('fake');
    await expect(insert('fake')).rejects.toMatchObject({ code: '23505' });
    await expect(insert('razorpay')).rejects.toMatchObject({ code: '23503' });
  });

  it('deduplicates webhook event IDs within each provider', async () => {
    const insert = (provider: string) =>
      deps.db.query(
        `INSERT INTO webhook_events (provider, provider_event_id, payload) VALUES ($1, 'event-1', '{}')`,
        [provider],
      );
    await insert('fake');
    await expect(insert('fake')).rejects.toMatchObject({ code: '23505' });
    await expect(insert('razorpay')).resolves.toBeDefined();
  });
});
