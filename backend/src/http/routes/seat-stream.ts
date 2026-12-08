import { Router } from 'express';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { AppError } from '../errors';
import { seatChannel } from '../../modules/seat-stream/seat-stream';

export function seatStreamRouter(deps: { db: Pool; redis: Redis }): Router {
  const router = Router();
  // Redis pub/sub connections cannot run regular commands. Share one subscriber
  // between all viewers of this API instance instead of one per browser tab.
  let subscriber: Redis | undefined;
  const listeners = new Map<string, Set<(version: string) => void>>();
  const subscriptions = new Map<string, Promise<unknown>>();

  function removeListener(channel: string, listener: (version: string) => void): void {
    const channelListeners = listeners.get(channel);
    channelListeners?.delete(listener);
    if (channelListeners?.size === 0) listeners.delete(channel);
    // Disconnect once the last viewer leaves. Subscriptions for unused channels
    // remain until then, avoiding unsubscribe/subscribe races between requests.
    if (listeners.size === 0 && subscriber) {
      subscriber.disconnect();
      subscriber = undefined;
      subscriptions.clear();
    }
  }

  async function addListener(channel: string, listener: (version: string) => void): Promise<void> {
    if (!subscriber) {
      subscriber = deps.redis.duplicate();
      subscriber.on('error', () => {
        // Clients continue polling and EventSource reconnects if the stream closes.
      });
      subscriber.on('message', (incoming, version) => {
        if (!/^\d+$/.test(version)) return;
        for (const notify of listeners.get(incoming) ?? []) notify(version);
      });
    }
    const channelListeners = listeners.get(channel) ?? new Set();
    channelListeners.add(listener);
    listeners.set(channel, channelListeners);
    let pending = subscriptions.get(channel);
    if (!pending) {
      pending = subscriber.subscribe(channel);
      subscriptions.set(channel, pending);
    }
    try {
      await pending;
    } catch (err) {
      if (subscriptions.get(channel) === pending) subscriptions.delete(channel);
      removeListener(channel, listener);
      throw err;
    }
  }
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
    let closed = false;
    const timers: { heartbeat?: NodeJS.Timeout } = {};
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(timers.heartbeat);
      removeListener(channel, notify);
    };
    res.once('close', close);
    const notify = (version: string) => {
      if (closed) return;
      if (res.writableLength > 64 * 1024) {
        res.destroy();
        return;
      }
      res.write(`id: ${version}\nevent: invalidate\ndata: {}\n\n`);
    };
    try {
      await addListener(channel, notify);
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
