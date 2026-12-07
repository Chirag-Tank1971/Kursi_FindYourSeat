import { Router } from 'express';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { Logger } from '../../infra/logger';

interface CheckResult {
  ok: boolean;
  latencyMs: number;
  error?: 'timeout' | 'unreachable';
}

// A fresh connection to a remote database (TLS handshake + session SETs) can
// take over a second; warm ones take ~150 ms. Still short enough that a hung
// dependency is reported quickly.
const CHECK_TIMEOUT_MS = 3_000;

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

  router.get('/health/ready', async (req, res) => {
    const [postgres, redis] = await Promise.all([
      runCheck('postgres', () => deps.db.query('SELECT 1'), req.log),
      runCheck('redis', () => deps.redis.ping(), req.log),
    ]);
    const ok = postgres.ok && redis.ok;
    res.status(ok ? 200 : 503).json({
      status: ok ? 'ok' : 'unavailable',
      checks: { postgres, redis },
    });
  });

  return router;
}

class CheckTimeoutError extends Error {}

/**
 * The response only says WHAT failed ('timeout' | 'unreachable'), never the raw
 * driver error: those can contain hostnames, ports, usernames or database
 * names, which help an attacker map the internal network. The full error goes
 * to the server log instead.
 */
async function runCheck(
  name: string,
  check: () => Promise<unknown>,
  log: Logger,
): Promise<CheckResult> {
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new CheckTimeoutError()), CHECK_TIMEOUT_MS);
      }),
    ]);
    return { ok: true, latencyMs: elapsed(started) };
  } catch (err) {
    log.warn({ err, dependency: name }, 'readiness check failed');
    const error = err instanceof CheckTimeoutError ? 'timeout' : 'unreachable';
    return { ok: false, latencyMs: elapsed(started), error };
  } finally {
    clearTimeout(timer);
  }
}

const elapsed = (started: number) => Math.round(performance.now() - started);
