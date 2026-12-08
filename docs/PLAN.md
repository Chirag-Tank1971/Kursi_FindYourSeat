# Kursi — Implementation Plan (Phase 0)

> *Kursi* (कुर्सी) means "chair / seat": a high-traffic event booking system.

Status: **awaiting approval**. Nothing is built yet.
Every feature below serves one of the four guarantees:

| # | Guarantee | Enforced by |
|---|-----------|-------------|
| G1 | A seat is never sold twice | Postgres partial unique index (final word) + Redis Lua all-or-nothing hold (fast filter) |
| G2 | Held seats are always released | BullMQ delayed expiry job + 1-min sweeper + Redis TTL as a last resort |
| G3 | Never charged twice / never pay without a seat | Idempotency keys, webhook-only confirmation, atomic webhook processing, reconciler, automatic refunds via outbox |
| G4 | Stays up during a spike | Waiting room, rate limits, bounded pools + timeouts, load shedding (429/503), 2 API instances |

---

## 1. Final decisions

| Topic | Decision |
|-------|----------|
| Hold duration | **2 min** when seats are selected. Extended **once to 8 min** when the user clicks "Pay". Max total ≈ 10 min. |
| Seat limits | Max **6 seats per booking**, max **1 active booking per user per event** (anti-hoarding). |
| Waiting room | **First-come, first-served** (strict join order). |
| Approaches | **A1** pg row locks · **A2** pg insert + unique index · **B** Redis Lua. Selected by `HOLD_STRATEGY`. |
| Auth | **Fake dev login** → signed JWT. Clearly documented as a stand-in for a real provider. |
| Late payment | Seats still free → **re-confirm**. Seats taken → **automatic refund**. |
| Payment failure | Recorded as a failed attempt; booking stays `PAYMENT_PENDING` so the user can retry. Only timeout expires it. |
| Source of truth | **Postgres.** Redis is a fast filter and can be lost without breaking G1. |
| Redis down | **Fail closed** (503) for holds under strategy B. Never fall back silently. |
| Money | Integer **paise** + `currency` column. Never floats. |
| Time | All expiry checks use Postgres `now()`, never the app server clock. |

---

## 2. Tech choices

| Area | Choice | Why |
|------|--------|-----|
| Runtime | Node 22 LTS, TypeScript strict | LTS, native fetch, stable |
| HTTP | Express 5 + Zod | Express 5 handles async errors natively |
| DB access | `pg` driver, hand-written SQL | Every lock is visible in the code; no ORM magic |
| Migrations | `node-pg-migrate` with **SQL** migrations | Plain SQL, up/down, simple CLI |
| Redis | `ioredis` | Lua `defineCommand`, pub/sub, used by BullMQ |
| Jobs | BullMQ | Delayed + repeatable jobs, dedupe via `jobId` |
| Rate limiting | `rate-limiter-flexible` (Redis) + Nginx `limit_req` | Battle-tested; two layers |
| JWT | `jose` | Modern, standards-compliant |
| Logging | `pino` + request id | Structured JSON logs |
| Metrics | `prom-client` | Prometheus standard |
| Tests | Jest + Supertest, real Postgres/Redis via Docker Compose (CI: GitHub Actions service containers) | Tests concurrency against the real thing |
| Load | k6 (run in a container on the compose network) | Avoids host networking noise |
| Email | Mailpit in Docker | Real SMTP, viewable inbox |
| Frontend | Next.js (App Router) + Tailwind | As specified |
| Repo layout | Two self-contained apps (`backend/`, `frontend/`), each with its own pnpm lockfile | Deployed separately (Render / Vercel); simple to understand |

---

## 3. Folder structure

Frontend and backend are **separate, self-contained projects** in their own folders (own `package.json`,
lockfile, lint config, `.env`). Inside the backend, the API and the worker are **one package with two
entrypoints**: same Docker image, different command.

```
kursi/
├── backend/                          # self-contained Node project → Render
│   ├── package.json  pnpm-lock.yaml  .env.example  Dockerfile  eslint.config.mjs
│   ├── src/
│   │   ├── api.ts                    # entrypoint: HTTP server
│   │   ├── worker.ts                 # entrypoint: BullMQ workers + repeatable jobs
│   │   ├── config/                   # env parsing with Zod (fail fast on bad config)
│   │   ├── infra/                    # db pool, redis, queues, logger, metrics, clock
│   │   ├── http/
│   │   │   ├── app.ts                # express app factory (used by tests)
│   │   │   ├── middleware/           # auth, admission, idempotency, rate-limit, errors
│   │   │   └── routes/
│   │   ├── modules/
│   │   │   ├── auth/
│   │   │   ├── events/
│   │   │   ├── bookings/
│   │   │   │   ├── state-machine.ts  # the ONLY place status transitions happen
│   │   │   │   ├── booking.service.ts
│   │   │   │   └── hold-strategies/  # pg-lock.ts (A1), pg-insert.ts (A2), redis-lua.ts (B)
│   │   │   ├── payments/
│   │   │   │   ├── provider.ts       # PaymentProvider interface
│   │   │   │   ├── fake.provider.ts
│   │   │   │   ├── razorpay.provider.ts
│   │   │   │   └── webhook.handler.ts
│   │   │   ├── outbox/
│   │   │   ├── waiting-room/
│   │   │   └── seat-stream/          # SSE + Redis pub/sub
│   │   ├── jobs/                     # expire-hold, sweeper, outbox, reconciler, admitter
│   │   └── lua/                      # hold.lua, release.lua, extend.lua
│   ├── migrations/                   # node-pg-migrate SQL files
│   ├── seeds/
│   └── test/
│       ├── unit/
│       └── integration/
├── frontend/                         # self-contained Next.js project → Vercel
├── infra/
│   ├── nginx/nginx.conf
│   ├── prometheus/prometheus.yml
│   └── grafana/{provisioning,dashboards}/
├── load/k6/                          # scripts + invariant-check.sql
├── benchmarks/RESULTS.md
├── docs/PLAN.md
├── DECISIONS.md
├── docker-compose.yml                # optional one-command stack
└── .github/workflows/ci.yml          # one job per app
```

---

## 4. Data model

```sql
users(id uuid pk, name text unique, created_at timestamptz)

events(
  id uuid pk, name text, starts_at timestamptz, sale_opens_at timestamptz,
  status text check (status in ('draft','on_sale','closed')),
  high_demand boolean default false,          -- waiting room + admission token required
  max_seats_per_booking int default 6
)

seats(
  id uuid pk, event_id uuid fk, section text, row text, number int,
  price_paise int check (price_paise > 0), currency char(3) default 'INR',
  unique (event_id, section, row, number),
  unique (id, event_id)                        -- target for the composite FK below
)

bookings(
  id uuid pk, user_id uuid fk, event_id uuid fk,
  status text,                                 -- HELD|PAYMENT_PENDING|CONFIRMED|EXPIRED|CANCELLED|REFUNDED
  amount_paise int, currency char(3),
  expires_at timestamptz,
  hold_extended boolean default false,
  version int default 0,                       -- bumped on every transition
  created_at, updated_at timestamptz
)
-- one active booking per user per event:
create unique index on bookings(user_id, event_id) where status in ('HELD','PAYMENT_PENDING');
create index on bookings(expires_at) where status in ('HELD','PAYMENT_PENDING');  -- sweeper

booking_seats(
  booking_id uuid fk, seat_id uuid, event_id uuid,
  status text check (status in ('active','released')),
  foreign key (seat_id, event_id) references seats(id, event_id),  -- event_id can't lie
  primary key (booking_id, seat_id)
)
-- THE safety net for G1:
create unique index booking_seats_one_active
  on booking_seats(event_id, seat_id) where status = 'active';

payments(
  id uuid pk, booking_id uuid fk, provider text,
  provider_order_id text unique, provider_payment_id text unique,
  status text,                                 -- CREATED|CAPTURED|FAILED|REFUND_PENDING|REFUNDED
  amount_paise int, currency char(3), created_at, updated_at
)

refunds(
  id uuid pk, payment_id uuid fk unique,       -- one full refund per payment
  provider_refund_id text unique, status text, reason text, created_at, updated_at
)

idempotency_keys(
  user_id uuid, key text, endpoint text, request_hash text,
  status text check (status in ('in_progress','completed')),
  response_code int, response_body jsonb, created_at timestamptz,
  primary key (user_id, key)
)

webhook_events(
  provider text, provider_event_id text, received_at timestamptz, payload jsonb,
  primary key (provider, provider_event_id)
)

outbox(
  id bigserial pk, type text, payload jsonb,
  attempts int default 0, next_attempt_at timestamptz default now(),
  last_error text, created_at timestamptz, processed_at timestamptz
)
create index on outbox(next_attempt_at) where processed_at is null;
```

**Refinement vs. the original spec:** `booking_seats.status` is just `active | released` rather than repeating
the booking status. That leaves one status field to keep in sync instead of two. The booking's lifecycle lives in `bookings.status`.

---

## 5. Booking state machine

```
            hold                 pay start               captured webhook
(none) ───────────► HELD ───────────────► PAYMENT_PENDING ─────────────► CONFIRMED
                     │  │                         │
            release  │  │ timeout                 │ timeout
                     ▼  ▼                         ▼
               CANCELLED  EXPIRED ◄───────────────┘
                              │
          late capture,       │       late capture,
          seats still free    │       seats taken
          ┌───────────────────┴───────────────────┐
          ▼                                       ▼
      CONFIRMED                               REFUNDED
```

- `state-machine.ts` exports `transition(tx, bookingId, from[], to, sideEffects)`. It runs
  `UPDATE bookings SET status=$to, version=version+1 WHERE id=$id AND status = ANY($from) RETURNING *`.
  Zero rows means someone else won the race, and the caller handles it. **No other code writes `bookings.status`.**
- Entering EXPIRED/CANCELLED/REFUNDED releases the booking's `booking_seats` in the **same transaction**.
- Payment failure is **not** a booking transition (the user can retry).
- A second captured payment on a CONFIRMED booking does not change the booking; that payment is refunded.

---

## 6. Key flows

### 6.1 Hold: `POST /bookings` (Idempotency-Key, admission token if `high_demand`)

Shared by all strategies: validate (≤ 6 seats, seats belong to event, sale is open), check the user has no active booking.

**A1, pessimistic locks**
```sql
BEGIN;
SELECT id FROM seats WHERE id = ANY($1) ORDER BY id FOR UPDATE;   -- fixed order ⇒ no deadlocks
-- lazy cleanup: release any expired active rows on these seats
-- check none of these seats has an active booking_seats row
INSERT booking + booking_seats;
COMMIT;
```
**A2, optimistic insert**
```sql
BEGIN;
-- lazy cleanup of expired rows on these seats
INSERT booking + booking_seats;      -- unique violation 23505 ⇒ "seat taken", ROLLBACK
COMMIT;
```
**B, Redis Lua then Postgres**
1. `hold.lua`: if **any** `hold:{eventId}:{seatId}` key exists → return the conflicting seats. Otherwise `SET` every key = bookingId with `PX = holdMs + grace`. Atomic, all-or-nothing.
2. Postgres transaction inserts booking + booking_seats (the unique index still applies).
3. If step 2 fails → `release.lua` (**compare-and-delete**: only deletes keys whose value is still this bookingId).
4. Schedule the expiry job; publish "seats held".

The `{eventId}` hash tag keeps all of an event's keys in one Redis Cluster slot, so the Lua script stays cluster-safe.

### 6.2 Expiry (G2)
- **Primary:** BullMQ delayed job `jobId = expire:{bookingId}` (deduped), delay = hold length. It runs `transition(→EXPIRED)`. If the booking was already confirmed, it does nothing. Then it releases the Redis keys (compare-and-delete) and publishes "seats freed".
- **Safety net:** a sweeper every 60 s finds `status IN (HELD,PAYMENT_PENDING) AND expires_at < now()` using `FOR UPDATE SKIP LOCKED` in batches and runs the same transition.
- **Last resort:** Redis TTL = hold + 15 s grace. Postgres always frees first, so Redis never says "free" while Postgres still says "held".
- No keyspace notifications (they are fire-and-forget and lost on disconnect).

### 6.3 Start payment: `POST /bookings/:id/payment` (Idempotency-Key)
1. Idempotency middleware: `INSERT ... ON CONFLICT DO NOTHING` on `(user_id, key)`.
   - Completed, same body → replay the stored response.
   - Same key, different body → 422.
   - Still in progress → 409 (retry later).
2. Lock the booking (`FOR UPDATE`) and check ownership plus status HELD (or PAYMENT_PENDING → return the existing order).
3. Create the provider order. `receipt = bookingId` and the amount comes from the DB, never from the client.
4. `transition(HELD→PAYMENT_PENDING)`, extend `expires_at` to now + 8 min (only once), extend Redis TTL (`extend.lua`, owner-checked), reschedule the expiry job.
5. Razorpay Checkout `timeout` is set to the remaining hold time, which cuts down late payments.

### 6.4 Confirm: `POST /webhooks/:provider` (G3)
1. Read the **raw body** (`express.raw` on this route only). Verify HMAC-SHA256 with a timing-safe compare. If invalid → 400, metric `webhook_events_total{result="invalid_signature"}`.
2. **One transaction:**
   - `INSERT webhook_events ... ON CONFLICT DO NOTHING`. 0 rows → duplicate → COMMIT, 200.
   - Upsert the payment by `provider_payment_id` (business-level idempotency, the second line of defense).
   - Verify amount and currency match the booking.
   - Lock the booking `FOR UPDATE`, then:
     - PAYMENT_PENDING / HELD → CONFIRMED, outbox `email.booking_confirmed`
     - EXPIRED → try to re-insert the `active` booking_seats rows.
       - Success → CONFIRMED.
       - 23505 (seat taken) → REFUNDED, refund row + outbox `refund.requested`.
     - Already CONFIRMED by a **different** payment → refund this payment.
   - COMMIT.
3. Return 200 fast. Slow work (email, refund API calls) goes through the outbox.

Because the dedupe insert sits **inside** the business transaction, a crash mid-way rolls both back and the provider's retry is processed properly.

Events handled: `payment.captured` (confirm), `payment.failed` (record attempt), `refund.processed` / `refund.failed`.

### 6.5 Reconciler (G3: webhooks that never arrive)
Every 60 s: payments `CREATED` older than 2 min → ask the provider for the order's payments → feed any captured payment into the **same** handler as the webhook. The client redirect never confirms anything.

### 6.6 Outbox worker
- Polls `outbox WHERE processed_at IS NULL AND next_attempt_at <= now() ORDER BY id LIMIT 20 FOR UPDATE SKIP LOCKED`. This is where `SKIP LOCKED` belongs.
- Exponential backoff. After 10 attempts the row is marked dead and an alert metric fires.
- `refund.requested`: before calling the refund API, fetch existing refunds for the payment from the provider. If one already exists, record it instead of refunding again (safe to retry).
- `email.*` → Mailpit via SMTP.

### 6.7 Waiting room (high-demand events)
- `POST /events/:id/waiting-room/join` → `INCR wr:{e}:seq`, then `ZADD NX wr:{e}:queue seq userId` (strict FCFS; rejoining keeps the original place).
- `GET .../status` (poll every 3–5 s) → `ZRANK` position, plus a heartbeat in `wr:{e}:seen`. If admitted, it returns the token.
- **Admitter** (BullMQ repeatable, every 1 s, single concurrency): removes users not seen for 30 s, `ZPOPMIN` up to N (`ADMIT_PER_SEC`) while active admitted users < `MAX_ACTIVE`, and marks them admitted.
- Admission token: JWT `{sub:userId, aud:eventId, exp: 10 min}`. Only the **hold** endpoint requires it. Later steps are protected by booking ownership.

### 6.8 Rate limiting
- **Nginx:** `limit_req` per IP (cheap, protects Node).
- **App:** `rate-limiter-flexible` per user and per IP, with stricter limits on `POST /bookings` and `/payment`.
- Responses: `429` + `Retry-After` + `RateLimit-*` headers.

### 6.9 Live seat updates (SSE)
- `GET /events/:id/seats` → snapshot + `version`.
- `GET /events/:id/seats/stream` → SSE. Every change publishes `{version, seatIds, state}` on `seats:{eventId}`. Each API instance subscribes and fans the message out to its clients.
- The version comes from `INCR seatver:{eventId}`. The client sends `Last-Event-ID`; if it sees a version gap, it refetches the snapshot.
- Heartbeat comment every 15 s. Nginx: `proxy_buffering off`, long `proxy_read_timeout`.

### 6.10 Staying up (G4)
- Bounded `pg` pool (e.g. 20 per instance), `statement_timeout` 5 s, `lock_timeout` 2 s, request timeout 10 s.
- `/health/live` (process up) vs `/health/ready` (DB + Redis reachable). Nginx only routes to ready instances.
- Graceful shutdown on SIGTERM: stop accepting requests, drain, close pools.
- Overload produces fast 429/503 responses instead of slow timeouts.

---

## 7. API surface

| Method | Path | Notes |
|--------|------|-------|
| POST | `/auth/dev-login` | `{name}` → JWT |
| GET | `/events/:id` | |
| GET | `/events/:id/seats` | snapshot + version |
| GET | `/events/:id/seats/stream` | SSE |
| POST | `/events/:id/waiting-room/join` | |
| GET | `/events/:id/waiting-room/status` | position / admission token |
| POST | `/bookings` | hold; Idempotency-Key; admission token if high-demand |
| GET | `/bookings/:id` | owner only |
| DELETE | `/bookings/:id` | release (HELD only) |
| POST | `/bookings/:id/payment` | Idempotency-Key; returns order |
| POST | `/webhooks/razorpay` · `/webhooks/fake` | raw body, HMAC |
| POST | `/dev/fake-checkout/:orderId` | fake provider: `{outcome, delayMs, duplicates}` (dev/test only) |
| GET | `/health/live` · `/health/ready` · `/metrics` | |

Errors use a consistent JSON shape: `{ error: { code, message, details? } }`.

---

## 8. Testing: every claim has a test

| Guarantee | Test |
|-----------|------|
| G1 | 100 parallel holds on the same seat → exactly 1 success. **Run for A1, A2 and B.** |
| G1 | Overlapping multi-seat holds (e.g. [1,2] vs [2,3]) → never a partial hold, no deadlock |
| G1 | Redis flushed mid-test (strategy B) → Postgres index still blocks the double hold |
| G2 | Hold expires → seat available in DB, Redis and the SSE stream |
| G2 | Expiry job lost → sweeper frees the seat |
| G2 | Postgres insert fails after the Lua hold → Redis keys released |
| G3 | Duplicate webhook → processed once |
| G3 | Invalid signature → 400, nothing changes |
| G3 | Webhook arrives before the client redirect → confirmed; redirect just reads the status |
| G3 | Payment after expiry, seat still free → re-confirmed |
| G3 | Payment after expiry, seat resold → refunded |
| G3 | Expiry job and webhook race on the same booking → consistent end state |
| G3 | Two payments on one booking → second one refunded |
| G3 | Same Idempotency-Key → same order. Different body → 422 |
| G3 | Webhook never arrives → reconciler confirms |
| G3 | Crash between dedupe and processing (injected fault) → retry still confirms |
| G4 | Rate limit returns 429; missing admission token on a high-demand event returns 403 |
| — | State machine: every illegal transition is rejected (unit) |

Hold durations are configurable, so tests use ~1 s holds.

---

## 9. Load testing (Phase 7)

- **Scenarios:** (1) *rush*: 5,000 VUs, 200 seats, random picks. (2) *hot seats*: everyone wants the same 10 seats.
- Run against **A1, A2, B** under identical conditions; k6 runs in a container on the compose network.
- After each run, `invariant-check.sql` checks that:
  - no seat has more than one active booking_seats row
  - seats sold ≤ 200
  - every CAPTURED payment belongs to a CONFIRMED booking or has a refund
- Results go to `benchmarks/RESULTS.md`: p50/p95/p99, throughput, error rate, Postgres CPU.
- They will be presented as a **relative** comparison: everything runs on one laptop, so absolute numbers mean little.

---

## 10. Observability (Phase 6)

Metrics:
- `http_request_duration_seconds{route,method,status}` (histogram → p95)
- `hold_attempts_total{strategy,result}`
- `bookings_expired_total{source=job|sweeper}`
- `webhook_processing_seconds`, `webhook_events_total{result}`
- `bullmq_queue_depth{queue}`
- `outbox_pending`, `outbox_dead_total`
- `waiting_room_size{event}`
- `sse_connections`
- `refunds_total{reason}`

The Grafana dashboard is provisioned from JSON in the repo.

---

## 11. Phases and "done" criteria

| Phase | Deliverable | Done when |
|-------|-------------|-----------|
| 1 | Skeleton: pnpm, TS strict, ESLint/Prettier, compose (pg, redis, api), migrations, seed (1 event, 500 seats), `/health`, CI | `docker compose up` works and CI is green |
| 2 | A1 + A2 holds, state machine, lazy expiry, dev login, idempotency | 100-parallel test passes for A1 and A2 |
| 3 | B (Lua), BullMQ expiry + sweeper, worker container, `HOLD_STRATEGY` flag | G1/G2 tests pass for all strategies |
| 4 | Payments, fake + Razorpay, webhooks, outbox, Mailpit, reconciler, refunds | All G3 tests pass |
| 5 | Waiting room, rate limits, SSE + pub/sub, Nginx + 2 API instances | SSE update seen across instances in a test |
| 6 | Metrics + Grafana dashboard | Dashboard shows live data during a k6 smoke run |
| 7 | k6 + invariant check + RESULTS.md | 3 strategies benchmarked, invariants hold |
| 8 | Next.js: event, waiting room, live seat grid, checkout, confirmation | Full flow works in a browser with the fake provider |
| 9 | README: Mermaid architecture + state diagram, guarantees, benchmarks, failure scenarios, quickstart | |
| 10 | Deploy: API on Render (worker in-process), frontend on Vercel, Postgres on Supabase, Redis on Render Key Value / Upstash, Razorpay webhooks to the Render URL | Live demo link works end to end with the fake provider |

**Environment (see DECISIONS.md D24–D28):** daily development without Docker, using Supabase (dev DB),
Memurai (Redis) and local Postgres (tests). Docker Compose stays as an optional one-command setup.

After each phase: run the tests, show what was built and how to try it, explain the decisions, commit, then wait for go-ahead.

---

## 12. Known limitations (stated in the README)
- Fake auth; no real user accounts.
- A single Postgres and a single Redis (no replicas or failover). Redis loss is safe for G1 but drops waiting-room state.
- Razorpay webhooks need a tunnel (cloudflared/ngrok) locally; the fake provider is the default.
- Benchmarks come from one machine and are only valid as a relative comparison.
