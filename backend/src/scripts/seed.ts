import type { Pool } from 'pg';
import { loadConfig } from '../config/env';
import { createPool } from '../infra/db';
import { createLogger } from '../infra/logger';

/** A fixed id makes the seed idempotent and easy to reference in demos and k6 scripts. */
export const DEMO_EVENT_ID = '00000000-0000-4000-8000-000000000001';

/**
 * 5 sections x 10 rows x 10 seats = 500 seats.
 * Prices are in paise (499900 = Rs 4,999.00).
 */
const SECTIONS = [
  { section: 'A', pricePaise: 499_900 },
  { section: 'B', pricePaise: 349_900 },
  { section: 'C', pricePaise: 249_900 },
  { section: 'D', pricePaise: 149_900 },
  { section: 'E', pricePaise: 99_900 },
] as const;
const ROWS = 10;
const SEATS_PER_ROW = 10;

/**
 * Safe to run any number of times (ON CONFLICT DO NOTHING), so it can run on
 * every deploy without creating duplicates.
 */
export async function seed(db: Pool): Promise<{ eventId: string; seatCount: number }> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO events (id, name, venue, starts_at, sale_opens_at, status)
       VALUES ($1, 'Kursi Launch Night', 'Kursi Arena, Mumbai',
               now() + interval '30 days', now() - interval '1 hour', 'on_sale')
       ON CONFLICT (id) DO NOTHING`,
      [DEMO_EVENT_ID],
    );

    // One set-based INSERT instead of 500 round trips. Row labels are 'A'..'J'.
    await client.query(
      `INSERT INTO seats (event_id, section, row_label, seat_number, price_paise, category)
       SELECT $1, s.section, chr(64 + r), n, s.price_paise,
         CASE WHEN s.section IN ('D', 'E') THEN 'classic'
              WHEN r >= 9 THEN 'recliner'
              WHEN r >= 5 THEN 'premium'
              ELSE 'prime' END
       FROM unnest($2::text[], $3::int[]) AS s(section, price_paise)
       CROSS JOIN generate_series(1, $4::int) AS r
       CROSS JOIN generate_series(1, $5::int) AS n
       ON CONFLICT ON CONSTRAINT seats_unique_position DO NOTHING`,
      [
        DEMO_EVENT_ID,
        SECTIONS.map((s) => s.section),
        SECTIONS.map((s) => s.pricePaise),
        ROWS,
        SEATS_PER_ROW,
      ],
    );

    await client.query('COMMIT');

    const { rows } = await client.query<{ count: string }>(
      'SELECT count(*) FROM seats WHERE event_id = $1',
      [DEMO_EVENT_ID],
    );
    return { eventId: DEMO_EVENT_ID, seatCount: Number(rows[0]?.count ?? 0) };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Run only when executed directly (`pnpm db:seed`), not when imported by tests.
if (require.main === module) {
  const config = loadConfig();
  const logger = createLogger(config);
  const db = createPool(config, logger);
  seed(db)
    .then((result) => logger.info(result, 'seed complete'))
    .catch((err: unknown) => {
      logger.error({ err }, 'seed failed');
      process.exitCode = 1;
    })
    .finally(() => void db.end());
}
