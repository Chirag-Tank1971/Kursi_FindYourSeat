import { Router } from 'express';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { Config } from '../../config/env';
import { AppError } from '../errors';
import { currentUser, requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rate-limit';
import {
  MAX_PICKS,
  leaveParty,
  partyChannel,
  readParty,
  updatePresence,
} from '../../modules/party/party';

// Party ids are made by the browser that starts the party: 128+ random bits,
// base64url. Knowing the id is what lets you watch the party, like a meeting link.
const params = z.object({ id: z.uuid(), party: z.string().regex(/^[A-Za-z0-9_-]{16,40}$/) });
const presence = z.object({
  picks: z.array(z.string().min(1).max(64)).max(MAX_PICKS),
  looking: z.string().min(1).max(64).nullable(),
});

/**
 * Booking parties (modules/party/party.ts):
 *   POST   /events/:id/parties/:party/presence  join / update (signed in)
 *   DELETE /events/:id/parties/:party/presence  leave (signed in)
 *   GET    /events/:id/parties/:party/stream    Server-Sent Events: a full
 *                                               snapshot of the party on every change
 *
 * Mounted before the global per-IP limit: moving the pointer over seats sends
 * frequent small updates, so the party has its own, higher, limit.
 */
export function partyRouter(deps: { db: Pool; redis: Redis; config: Config }): Router {
  const router = Router();
  router.use(
    '/events/:id/parties',
    rateLimit(deps.redis, 'party', 300, (req) => req.ip ?? 'unknown'),
  );

  const assertEvent = async (id: string) => {
    const event = await deps.db.query(`SELECT 1 FROM events WHERE id = $1 AND status <> 'draft'`, [
      id,
    ]);
    if (!event.rowCount) throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
  };

  router.post('/events/:id/parties/:party/presence', requireAuth(deps.config), async (req, res) => {
    const { id, party } = params.parse(req.params);
    const body = presence.parse(req.body);
    await assertEvent(id);
    const members = await updatePresence(deps.redis, id, party, currentUser(req), body);
    res.json({ you: currentUser(req).id, members });
  });

  router.delete(
    '/events/:id/parties/:party/presence',
    requireAuth(deps.config),
    async (req, res) => {
      const { id, party } = params.parse(req.params);
      await leaveParty(deps.redis, id, party, currentUser(req).id);
      res.status(204).end();
    },
  );

  // One shared Redis subscriber per API instance, as in seat-stream.ts.
  let subscriber: Redis | undefined;
  const listeners = new Map<string, Set<(snapshot: string) => void>>();
  const remove = (channel: string, listener: (snapshot: string) => void) => {
    const set = listeners.get(channel);
    set?.delete(listener);
    if (set?.size === 0) {
      listeners.delete(channel);
      void subscriber?.unsubscribe(channel).catch(() => {});
    }
    if (listeners.size === 0 && subscriber) {
      subscriber.disconnect();
      subscriber = undefined;
    }
  };
  const add = async (channel: string, listener: (snapshot: string) => void) => {
    if (!subscriber) {
      subscriber = deps.redis.duplicate();
      subscriber.on('error', () => {
        // EventSource reconnects; the client also re-reads on every snapshot.
      });
      subscriber.on('message', (incoming, snapshot) => {
        for (const notify of listeners.get(incoming) ?? []) notify(snapshot);
      });
    }
    const set = listeners.get(channel) ?? new Set();
    const first = set.size === 0;
    set.add(listener);
    listeners.set(channel, set);
    if (first) await subscriber.subscribe(channel);
  };

  router.get('/events/:id/parties/:party/stream', async (req, res) => {
    const { id, party } = params.parse(req.params);
    await assertEvent(id);
    const channel = partyChannel(id, party);
    let closed = false;
    const timers: { heartbeat?: NodeJS.Timeout } = {};
    const send = (snapshot: string) => {
      if (closed) return;
      if (res.writableLength > 64 * 1024) {
        res.destroy();
        return;
      }
      res.write(`event: party\ndata: ${snapshot}\n\n`);
    };
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(timers.heartbeat);
      remove(channel, send);
    };
    res.once('close', close);
    try {
      await add(channel, send);
    } catch {
      close();
      throw new AppError(
        503,
        'STREAM_UNAVAILABLE',
        'Party stream temporarily unavailable',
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
    // The current party straight away, then again every 15 s: that also drops
    // members whose tab closed without saying goodbye.
    const resend = async () => send(JSON.stringify(await readParty(deps.redis, id, party)));
    await resend().catch(() => {});
    timers.heartbeat = setInterval(() => void resend().catch(() => {}), 15_000);
    timers.heartbeat.unref();
  });

  return router;
}
