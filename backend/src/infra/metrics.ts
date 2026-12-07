import { Histogram, Counter, Registry } from '@prometheus-io/client';
import type { RequestHandler } from 'express';

// Explicit route names prevent user-controlled URLs from creating unlimited labels.
function routeLabel(path: string): string {
  if (/^\/events\/[^/]+\/seats$/.test(path)) return '/events/:id/seats';
  if (/^\/events\/[^/]+$/.test(path)) return '/events/:id';
  if (/^\/bookings\/[^/]+\/payment$/.test(path)) return '/bookings/:id/payment';
  if (/^\/bookings\/[^/]+$/.test(path)) return '/bookings/:id';
  if (/^\/dev\/fake-checkout\/[^/]+$/.test(path)) return '/dev/fake-checkout/:orderId';
  if (['/events', '/bookings', '/auth/dev-login', '/webhooks/razorpay'].includes(path)) return path;
  return 'other';
}

export function createMetrics() {
  const registry = new Registry();
  const duration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'route', 'status'] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10],
    registers: [registry],
  });
  const holds = new Counter({
    name: 'hold_attempts_total',
    help: 'Seat hold requests by strategy and outcome',
    labelNames: ['strategy', 'result'] as const,
    registers: [registry],
  });
  const middleware: RequestHandler = (req, res, next) => {
    if (req.path.startsWith('/health') || req.path === '/metrics') return next();
    const started = process.hrtime.bigint();
    res.once('finish', () => {
      const elapsed = Number(process.hrtime.bigint() - started) / 1e9;
      const method = ['GET', 'POST', 'DELETE', 'PUT', 'PATCH'].includes(req.method)
        ? req.method
        : 'OTHER';
      duration.observe(
        { method, route: routeLabel(req.path), status: String(res.statusCode) },
        elapsed,
      );
    });
    next();
  };
  return {
    registry,
    middleware,
    recordHold: (strategy: string, status: number) => {
      const result = status >= 500 ? 'error' : status >= 400 ? 'rejected' : 'success';
      holds.inc({ strategy, result });
    },
  };
}
