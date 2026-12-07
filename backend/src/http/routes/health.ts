import { Router } from 'express';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';

interface CheckResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

const CHECK_TIMEOUT_MS = 1_000;

/**
 * Two different questions, two endpoints (the Kubernetes convention):
 *
 * - /health/live:  "Is the process alive?" Never touches dependencies. If this
 *   fails, the orchestrator restarts the container.
 * - /health/ready: "Can I serve traffic right now?" Checks Postgres and Redis.
 *   If this fails, the load balancer stops sending requests here, but the
 *   process is NOT restarted (restarting would not fix a down database).
 */
export function healthRouter(deps: { db: Pool; redis: Redis }): Router {
  const router = Router();

  router.get('/health/live', (_req, res) => {
    res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
  });

  router.get('/health/ready', async (_req, res) => {
    const [postgres, redis] = await Promise.all([
      runCheck(() => deps.db.query('SELECT 1')),
      runCheck(() => deps.redis.ping()),
    ]);
    const ok = postgres.ok && redis.ok;
    res.status(ok ? 200 : 503).json({
      status: ok ? 'ok' : 'unavailable',
      checks: { postgres, redis },
    });
  });

  return router;
}

async function runCheck(check: () => Promise<unknown>): Promise<CheckResult> {
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS);
      }),
    ]);
    return { ok: true, latencyMs: elapsed(started) };
  } catch (err) {
    return { ok: false, latencyMs: elapsed(started), error: (err as Error).message || 'failed' };
  } finally {
    clearTimeout(timer);
  }
}

const elapsed = (started: number) => Math.round(performance.now() - started);
