import { Router } from 'express';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { AppError } from '../errors';
import { seatChannel } from '../../modules/seat-stream/seat-stream';

export function seatStreamRouter(deps: { db: Pool; redis: Redis }): Router {
  const router = Router();
  router.get('/events/:id/seats/stream', async (req, res) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const event = await deps.db.query(`SELECT 1 FROM events WHERE id = $1 AND status <> 'draft'`, [
      id,
    ]);
    if (!event.rowCount) throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    const channel = seatChannel(id);
    try {
      await deps.redis.ping();
    } catch {
      throw new AppError(
        503,
        'STREAM_UNAVAILABLE',
        'Seat stream temporarily unavailable',
        undefined,
        true,
      );
    }
    const subscriber = deps.redis.duplicate();
    let closed = false;
    const timers: { heartbeat?: NodeJS.Timeout } = {};
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(timers.heartbeat);
      subscriber.disconnect();
    };
    res.once('close', close);
    subscriber.on('error', (err) => req.log.warn({ err }, 'seat stream Redis error'));
    subscriber.on('message', (incoming, version) => {
      if (incoming !== channel || closed || !/^\d+$/.test(version)) return;
      if (res.writableLength > 64 * 1024) {
        res.destroy();
        return;
      }
      res.write(`id: ${version}\nevent: invalidate\ndata: {}\n\n`);
    });
    try {
      await subscriber.subscribe(channel);
    } catch {
      close();
      throw new AppError(
        503,
        'STREAM_UNAVAILABLE',
        'Seat stream temporarily unavailable',
        undefined,
        true,
      );
    }
    if (closed) return;
    res.status(200).set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    // Always refetch on connect/reconnect. Pub/sub does not replay missed events.
    res.write('event: resync\ndata: {}\n\n');
    timers.heartbeat = setInterval(() => {
      if (res.writableLength > 64 * 1024) {
        res.destroy();
        return;
      }
      res.write('event: resync\ndata: {}\n\n');
    }, 15_000);
    timers.heartbeat.unref();
  });
  return router;
}
