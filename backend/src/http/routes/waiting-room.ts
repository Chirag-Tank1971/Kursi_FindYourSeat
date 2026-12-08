import { Router } from 'express';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { Config } from '../../config/env';
import { joinWaitingRoom, waitingRoomStatus } from '../../modules/waiting-room/waiting-room';
import { AppError } from '../errors';
import { currentUser, requireAuth } from '../middleware/auth';

export function waitingRoomRouter(deps: { db: Pool; redis: Redis; config: Config }): Router {
  const router = Router();
  async function eventIdFor(params: unknown): Promise<string> {
    const { id } = z.object({ id: z.uuid() }).parse(params);
    const result = await deps.db.query(
      `SELECT 1 FROM events WHERE id = $1 AND high_demand AND status <> 'draft' AND starts_at > now()`,
      [id],
    );
    if (!result.rowCount) throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    return id;
  }
  router.post('/events/:id/waiting-room/join', requireAuth(deps.config), async (req, res) => {
    if (!deps.config.ENABLE_WAITING_ROOM_WORKER) {
      throw new AppError(
        503,
        'WAITING_ROOM_UNAVAILABLE',
        'The waiting room is temporarily unavailable',
        undefined,
        true,
      );
    }
    const eventId = await eventIdFor(req.params);
    await joinWaitingRoom(deps.redis, eventId, currentUser(req).id);
    res.json(
      await waitingRoomStatus(deps.redis, deps.config.JWT_SECRET, eventId, currentUser(req).id),
    );
  });
  router.get('/events/:id/waiting-room/status', requireAuth(deps.config), async (req, res) => {
    const eventId = await eventIdFor(req.params);
    res.json(
      await waitingRoomStatus(deps.redis, deps.config.JWT_SECRET, eventId, currentUser(req).id),
    );
  });
  return router;
}
