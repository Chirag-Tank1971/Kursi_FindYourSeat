# Decisions Log

Short record of important choices: what we chose, the alternatives, and why.

## D1: Postgres is the source of truth; Redis is a fast filter
- **Alternatives:** Redis as the authority for holds; Postgres only.
- **Why:** Redis can lose data (eviction, restart, failover). The partial unique index on
  `booking_seats(event_id, seat_id) WHERE status='active'` makes double-selling impossible even if Redis is wiped.
  Redis exists to reject losing requests cheaply, before they reach Postgres.

## D2: Three hold strategies (A1 locks, A2 optimistic insert, B Redis Lua)
- **Alternatives:** one Postgres approach only.
- **Why:** pessimistic locks queue contenders (more latency, fewer wasted writes), while optimistic inserts fail fast
  (less waiting, more aborted transactions). Benchmarking both against Redis shows the real tradeoff.

## D3: `NOWAIT`/`FOR UPDATE` for chosen seats; `SKIP LOCKED` for queues
- **Alternatives:** `SKIP LOCKED` for seat holds (as in the original spec).
- **Why:** `SKIP LOCKED` means "give me any free row". That suits job queues (outbox, sweeper), not a user picking
  specific seats. Locks are taken in `ORDER BY id` to prevent deadlocks.

## D4: 2-minute hold, extended once to 8 minutes at payment
- **Alternatives:** a fixed 10-minute hold; a fixed 2-minute hold.
- **Why:** a short selection hold limits hoarding. Payment (OTP/UPI) needs more time, so the hold is extended
  once, which avoids refunds for users who were simply slow.

## D5: Payment failure does not expire the booking
- **Alternatives:** expire the booking on `payment.failed` (original spec).
- **Why:** Razorpay allows retries on the same order; a declined card is one attempt, not the end of the booking.

## D6: Late payment re-confirms if the seats are still free, otherwise refunds
- **Alternatives:** always refund.
- **Why:** better for the user, and still safe: re-confirmation goes through the same unique index.

## D7: Webhook dedupe insert happens inside the business transaction
- **Alternatives:** dedupe insert first, process afterwards (original spec).
- **Why:** if the process crashed between the two steps, the retry would be treated as a duplicate and the user would
  have paid without getting a seat.

## D8: Reconciler job in addition to webhooks
- **Why:** webhooks can be lost. The reconciler polls the provider and feeds results into the same handler.

## D9: Refunds go through the outbox
- **Why:** an external API call can't take part in a database transaction. The refund intent is committed atomically and
  then executed with retries; existing refunds are checked first, so a retry never refunds twice.

## D10: Generic `idempotency_keys` table instead of a column on `bookings`
- **Why:** it works for every endpoint, stores the response for replay, and detects in-flight duplicates (409) and
  key reuse with a different body (422).

## D11: Fake dev login (JWT)
- **Alternatives:** full auth; no users.
- **Why:** per-user limits, rate limits and the waiting room need an identity. Real auth is out of scope for this
  project, and the fake login makes it easy for load tests to create thousands of users.

## D12: First-come, first-served waiting room
- **Alternatives:** randomised lottery for users who join before the sale opens.
- **Why:** chosen by the project owner; simpler to reason about. A lottery can be added later.

## D13: node-pg-migrate + raw `pg`
- **Alternatives:** Prisma, TypeORM, Drizzle.
- **Why:** the project is about locking and transactions; hand-written SQL keeps every lock explicit.

## D14: API and worker share one package with two entrypoints
- **Alternatives:** separate packages plus a shared library.
- **Why:** one Docker image and no shared-package build step, while the two can still be scaled independently.

## D15: Fail closed when Redis is unavailable (strategy B)
- **Why:** silently falling back changes the system's behaviour under load. A clear 503 is honest and easy to observe.

---

## Phase 1

## D16: TypeScript pinned to 5.9, not 7.x
- **Alternatives:** TypeScript 7 (the new native compiler).
- **Why:** typescript-eslint and ts tooling support `<6.1` only. A portfolio project should build on the
  stable ecosystem; upgrading later is a one-line change.

## D17: CommonJS backend; Jest with SWC
- **Alternatives:** native ESM; ts-jest; Vitest.
- **Why:** Jest's ESM support is still experimental, and the spec asks for Jest. SWC strips types very fast;
  type errors are caught separately by `tsc --noEmit` in CI. ESM-only libraries still work through Node 22's
  `require(esm)`.

## D18: Migrations grow phase by phase
- **Alternatives:** create the whole schema now.
- **Why:** the migration history then shows how the schema evolved, which is how real teams work.
  Phase 1 only has `events` and `seats`.

## D19: Separate liveness and readiness endpoints
- **Why:** `/health/live` failing means "restart me"; `/health/ready` failing means "stop sending me traffic".
  Restarting a container because Postgres is down would not help, so they must be separate.

## D20: Database-side timeouts on every connection
- `statement_timeout` 5 s, `lock_timeout` 2 s, `idle_in_transaction_session_timeout` 10 s.
- **Why:** during a spike, slow queries and stuck locks must fail fast instead of piling up. A forgotten open
  transaction would otherwise hold seat locks forever.

## D21: Migrations run as a one-shot container before the API starts
- **Alternatives:** run migrations inside API startup.
- **Why:** with 2+ API instances, both would race to migrate. One `migrate` job that the API waits for
  (`service_completed_successfully`) is the standard pattern (like a Kubernetes init Job).

## D22: Redis client uses `lazyConnect`
- **Why:** found while fixing a test hang. An ioredis client closed while still connecting leaves timers
  behind. Lazy clients only connect on first use, which the readiness check triggers at startup anyway.

## D23: Docker Postgres on host port 5433
- **Why:** many dev machines (including this one) already run a local Postgres on 5432. Configurable via `.env`.

---

## Environment and hosting

## D24: Daily development without Docker; Docker kept as optional
- **Chosen by the project owner:** Docker Desktop is heavy on the dev machine.
- **Setup:** Supabase (dev database), Memurai (Redis-compatible, native Windows), local Postgres (tests).
- **Why keep the Docker files:** they cost nothing and let any reviewer run the full stack with one command.

## D25: Supabase as the hosted Postgres, connected through the Session pooler
- **Alternatives:** Render Postgres (free tier expires), Neon.
- **Why Session pooler:** the direct connection is IPv6-only on the free tier (Render cannot reach it), and the
  Transaction pooler breaks session features we rely on: advisory locks (migrations) and per-session
  `statement_timeout` / `lock_timeout`.
- We use Supabase as **plain Postgres** only: no Supabase Auth, no client-side Data API.

## D26: Row Level Security on every table
- **Why:** Supabase exposes `public` tables through a REST API using a key that is public by design. RLS with no
  policies closes that API. The backend owns the tables, so it bypasses RLS and keeps full access.
  A test fails if any table is created without RLS.

## D27: Tests run on Supabase in their own schema (`kursi_test`)
- **Chosen by the project owner:** no local database at all. (Originally: tests on local Postgres.)
- **How it stays safe:** tests wipe tables, so they use the separate schema `kursi_test` (set by `search_path`).
  Development data lives in `public`. The test setup refuses to run if the test schema is `public`.
- **Region:** moved from Seoul (~150 ms per query from India) to Mumbai `ap-south-1` (~26 ms). Supabase cannot
  move a project, so a new project was created; migrations + seed rebuilt everything in seconds.
- CI still uses its own throwaway Postgres container.
- **Load tests (Phase 7)** will not run against free-tier Supabase: they would measure the network and the
  free-tier limits, not the system. That needs a decision when we get there (e.g. a temporary local or Docker
  Postgres just for benchmarks).

## D28: Hosting: Render (API) + Vercel (frontend) + Supabase (Postgres) + Render Key Value or Upstash (Redis)
- **Free-tier caveat:** Render free services sleep when idle, and background workers are a paid feature.
  The hosted demo therefore runs the worker inside the API process (`RUN_WORKER_IN_API=true`), and the sweeper
  runs at startup. Correctness never depends on timing: expired holds are also released lazily whenever someone
  tries to book those seats.

## D29: Frontend and backend as two self-contained projects (no monorepo workspace)
- **Chosen by the project owner.** Replaces the pnpm-workspace layout from Phase 0.
- **Alternatives:** pnpm workspace with shared tooling and a shared types package.
- **Why:** each app deploys on its own platform (Render / Vercel, root directory = the app's folder), so each
  having its own lockfile, config and `.env` keeps the boundaries obvious. The cost: the frontend can't import
  backend types directly. API types will be shared via the API's response shapes (and could later be generated
  from an OpenAPI spec).

## D30: Session settings applied with `SET` on connect, not as connection parameters
- **Found by a test:** Supabase's pooler (Supavisor) silently drops every connection startup parameter except
  `search_path`. Our `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` were
  simply not being applied (the server default is a 2-minute statement timeout and no lock timeout).
- **Fix:** one `SET ...` batch when each new pooled connection opens. It works through any session-mode pooler.
  Cost: one round trip per new connection; connections are reused.
- `test/integration/db-session.test.ts` asserts the settings really apply, so a future driver or pooler change
  cannot silently remove them.

## D31: The app refuses a remote database URL without SSL
- **Found while connecting:** the Supabase pooler accepts unencrypted connections, which would send the database
  password in plain text. Config validation now rejects any non-local `DATABASE_URL` without `sslmode`.
- Development uses `sslmode=no-verify` (encrypted, certificate not verified: Supabase uses its own CA).
  Production (Phase 10) will use `verify-full` with Supabase's CA certificate.

---

## Phase 2

## D32: Idempotency key stored in the SAME transaction as the work
- **Alternatives:** a separate "in progress" row written first, then updated (needs recovery logic when a
  process crashes mid-request: a stuck "in progress" key blocks retries forever unless something unlocks it).
- **Why:** the key row and the booking commit together or not at all. A crash leaves nothing behind, so a
  retry simply starts over. A concurrent retry with the same key waits on the key's primary key until the
  first request commits, then replays its stored response.
- Final 4xx answers (e.g. SEAT_UNAVAILABLE) are stored and replayed via a SAVEPOINT; 5xx and retryable errors
  (SEAT_BUSY) are not stored, so the client can retry with the same key.

## D33: Lazy expiry inside every hold
- **Why:** before checking whether seats are free, the hold transaction expires any overdue hold on those seats
  (and the user's own overdue hold). Correctness therefore never depends on background jobs running on time,
  which matters on a free-tier server that sleeps. The jobs in Phase 3 only make seats *appear* free sooner.
- Reads (seat map, GET booking) treat an overdue hold as expired without writing.

## D34: First A1 vs A2 numbers (100 users, 1 seat, Supabase Mumbai, pool of 10)
- A1 (pg-lock): ~10.4 s for all 100 requests. A2 (pg-insert): ~4.0 s.
- **Why the gap:** A1 makes every contender queue on the seat's row lock and each one holds a connection while
  waiting, then does its check. A2 losers only wait for the winner's insert to commit, then fail immediately.
  Under extreme contention for ONE seat, optimistic wins. Phase 7 will measure realistic mixes (many seats).
- Both: exactly 1 winner, 99 SEAT_UNAVAILABLE, 0 errors.

## D35: jsonwebtoken for login tokens
- **Alternatives:** `jose` (modern, but ESM-only, which Jest's CommonJS mode cannot load cleanly).
- Tokens are HS256 with issuer/audience checks, and the accepted algorithm is pinned to block "alg: none".

## D36. Share seat geometry and derive sightlines from the same eye point

Each upholstery type has an instanced cushion and frame. Availability and selection change per-instance colours. Section pitch follows the widest chair in the block, including the Premium arm pads. The camera, audience eye sockets and row-height calculation share the same seated eye reference.

## D37. Spend audience detail at the viewing distance

The overview uses a low-polygon crowd batch. Close to a seat, nearby figures switch to instanced clothing, faces, hair and refreshments. A shader uses one clock and instance data for slow gestures and the arrival animation. Reduced-motion mode freezes those gestures. The comparison tool saves a single frame on request and reuses the live canvas for the second seat.
