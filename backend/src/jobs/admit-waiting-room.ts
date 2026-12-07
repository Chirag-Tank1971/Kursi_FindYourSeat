import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { admitWaitingRoom } from '../modules/waiting-room/waiting-room';

export async function admitWaitingRooms(
  db: Pool,
  redis: Redis,
  perSecond: number,
  maxActive: number,
): Promise<void> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM events WHERE high_demand AND status = 'on_sale' AND starts_at > now() ORDER BY id`,
  );
  for (const event of rows) await admitWaitingRoom(redis, event.id, perSecond, maxActive);
}
