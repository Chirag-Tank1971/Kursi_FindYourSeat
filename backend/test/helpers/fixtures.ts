import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Config } from '../../src/config/env';
import { type AuthUser, signToken } from '../../src/modules/auth/auth.service';
import { DEMO_EVENT_ID, seed } from '../../src/scripts/seed';

export interface TestUser extends AuthUser {
  token: string;
  /** Ready-made Authorization header value. */
  auth: string;
}

/** Creates `count` users in ONE query and signs a token for each. */
export async function createUsers(
  db: Pool,
  config: Pick<Config, 'JWT_SECRET' | 'JWT_TTL_SECONDS'>,
  count: number,
  prefix = 'user',
): Promise<TestUser[]> {
  const names = Array.from({ length: count }, (_, i) => `${prefix}-${i}`);
  const { rows } = await db.query<AuthUser>(
    `INSERT INTO users (name) SELECT unnest($1::text[]) RETURNING id, name`,
    [names],
  );
  return rows.map((user) => {
    const token = signToken(config, user);
    return { ...user, token, auth: `Bearer ${token}` };
  });
}

/** Seeds the demo event and returns its seat ids in a stable order. */
export async function seedDemoEvent(db: Pool): Promise<{ eventId: string; seatIds: string[] }> {
  await seed(db);
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM seats WHERE event_id = $1 ORDER BY section, row_label, seat_number`,
    [DEMO_EVENT_ID],
  );
  return { eventId: DEMO_EVENT_ID, seatIds: rows.map((r) => r.id) };
}

export const newKey = (): string => randomUUID();
