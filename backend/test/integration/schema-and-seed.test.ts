import { DEMO_EVENT_ID, seed } from '../../src/scripts/seed';
import { createTestDeps, resetDatabase, type TestDeps } from '../helpers/deps';

describe('schema and seed', () => {
  let deps: TestDeps;

  beforeAll(() => {
    deps = createTestDeps();
  });
  beforeEach(() => resetDatabase(deps.db));
  afterAll(() => deps.close());

  it('seeds one event with 500 seats', async () => {
    const result = await seed(deps.db);
    expect(result).toEqual({ eventId: DEMO_EVENT_ID, seatCount: 500 });

    const { rows } = await deps.db.query<{ section: string; count: string }>(
      `SELECT section, count(*) FROM seats GROUP BY section ORDER BY section`,
    );
    expect(rows.map((r) => [r.section, Number(r.count)])).toEqual([
      ['A', 100],
      ['B', 100],
      ['C', 100],
      ['D', 100],
      ['E', 100],
    ]);
  });

  it('is idempotent: running it twice does not duplicate anything', async () => {
    await seed(deps.db);
    const second = await seed(deps.db);
    expect(second.seatCount).toBe(500);

    const { rows } = await deps.db.query<{ count: string }>('SELECT count(*) FROM events');
    expect(Number(rows[0]?.count)).toBe(1);
  });

  it('rejects a second copy of the same physical seat', async () => {
    await seed(deps.db);
    await expect(
      deps.db.query(
        `INSERT INTO seats (event_id, section, row_label, seat_number, price_paise)
         VALUES ($1, 'A', 'A', 1, 100)`,
        [DEMO_EVENT_ID],
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'seats_unique_position' });
  });

  it('rejects non-positive prices', async () => {
    await seed(deps.db);
    await expect(
      deps.db.query(
        `INSERT INTO seats (event_id, section, row_label, seat_number, price_paise)
         VALUES ($1, 'Z', 'A', 1, 0)`,
        [DEMO_EVENT_ID],
      ),
    ).rejects.toMatchObject({ code: '23514' }); // check_violation
  });

  it('rejects an event whose sale opens after it starts', async () => {
    await expect(
      deps.db.query(
        `INSERT INTO events (name, venue, starts_at, sale_opens_at)
         VALUES ('x', 'y', now(), now() + interval '1 day')`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'sale_opens_before_event' });
  });
});
