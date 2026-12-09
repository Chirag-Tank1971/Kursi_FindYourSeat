import { z } from 'zod';

/**
 * All configuration comes from environment variables and is validated once at
 * startup. A typo or a missing secret makes the process exit immediately with a
 * clear message, instead of failing on the first request at 2am.
 */
const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).refine(requiresSslWhenRemote, {
      message:
        'a remote database must use SSL: add ?sslmode=no-verify (encrypted) or ' +
        '?sslmode=verify-full&sslrootcert=<ca file> (encrypted + verified) to the URL',
    }),
    // Schema holding the tables. Tests use their own schema (kursi_test) so they
    // can wipe tables without touching development data in `public`.
    DB_SCHEMA: z
      .string()
      .regex(/^[a-z_][a-z0-9_]*$/, 'must be a lowercase SQL identifier')
      .default('public'),
    DB_POOL_MAX: z.coerce.number().int().positive().default(10),
    // Fail fast instead of letting slow queries pile up during a spike (guarantee 4).
    DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
    DB_LOCK_TIMEOUT_MS: z.coerce.number().int().positive().default(2_000),

    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    GOOGLE_PLACES_API_KEY: z.string().min(1).optional(),
    TMDB_READ_ACCESS_TOKEN: z.string().min(1).optional(),

    // Signs login tokens. Long and random: anyone who knows it can log in as anyone.
    JWT_SECRET: z.string().min(32, 'must be at least 32 characters (use a random value)'),
    JWT_TTL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(24 * 60 * 60),
    // POST /auth/dev-login lets ANYONE log in as ANY name (no password), so it is
    // OFF unless explicitly enabled. Turn it on only for local development/tests.
    ENABLE_DEV_LOGIN: z.stringbool().default(false),
    // Fake checkout is a local test facility, never enabled in production.
    ENABLE_FAKE_PAYMENTS: z.stringbool().default(false),
    ENABLE_DEMO_MODE: z.stringbool().default(false),
    RAZORPAY_WEBHOOK_SECRET: z.string().min(8).optional(),
    ENABLE_RAZORPAY_TEST_MODE: z.stringbool().default(false),
    RAZORPAY_KEY_ID: z.string().optional(),
    RAZORPAY_KEY_SECRET: z.string().optional(),
    ENABLE_METRICS: z.stringbool().default(false),
    ENABLE_RATE_LIMIT: z.stringbool().default(false),
    TRUST_PROXY: z.stringbool().default(false),
    RATE_LIMIT_IP_PER_MINUTE: z.coerce.number().int().positive().default(120),
    RATE_LIMIT_BOOKING_PER_MINUTE: z.coerce.number().int().positive().default(20),
    WAITING_ROOM_ADMIT_PER_SECOND: z.coerce.number().int().positive().default(10),
    WAITING_ROOM_MAX_ACTIVE: z.coerce.number().int().positive().default(200),
    ENABLE_WAITING_ROOM_WORKER: z.stringbool().default(false),

    // How seats are held (see DECISIONS.md D2):
    //   pg-lock   = A1: lock the seat rows (SELECT ... FOR UPDATE), then check and insert
    //   pg-insert = A2: just insert; the partial unique index rejects the loser
    //   (redis    = B: Redis Lua script, Phase 3)
    HOLD_STRATEGY: z.enum(['pg-lock', 'pg-insert', 'redis']).default('pg-lock'),
    // Seat selection hold (D4). Extended once at payment start (Phase 4).
    HOLD_DURATION_SECONDS: z.coerce.number().int().positive().default(120),

    SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  })
  .superRefine((config, context) => {
    if (
      config.ENABLE_RAZORPAY_TEST_MODE &&
      (config.ENABLE_FAKE_PAYMENTS ||
        config.NODE_ENV === 'production' ||
        !config.RAZORPAY_KEY_ID?.startsWith('rzp_test_') ||
        !config.RAZORPAY_KEY_SECRET ||
        !config.RAZORPAY_WEBHOOK_SECRET)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['ENABLE_RAZORPAY_TEST_MODE'],
        message:
          'requires non-production mode, fake payments disabled, a Razorpay test key, key secret, and webhook secret',
      });
    }
  });

export type Config = z.infer<typeof envSchema>;

/**
 * Supabase's pooler happily accepts unencrypted connections, which would send
 * the database password in plain text. So any database that is not on this
 * machine (or a Docker service name, which has no dot) must ask for SSL.
 */
function requiresSslWhenRemote(url: string): boolean {
  const { hostname, searchParams } = new URL(url);
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(hostname) || !hostname.includes('.');
  const sslmode = searchParams.get('sslmode');
  return isLocal || (sslmode !== null && sslmode !== 'disable');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}
