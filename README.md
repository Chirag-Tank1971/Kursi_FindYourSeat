# Kursi

A high-traffic event booking system, built to demonstrate concurrency control, consistency,
payments and observability. _Kursi_ (कुर्सी) means "seat".

> Work in progress, built in phases. See [docs/PLAN.md](docs/PLAN.md) for the full plan and
> [DECISIONS.md](DECISIONS.md) for the reasoning behind each choice.

## Inside the auditorium

![A recording of the 500-seat hall, the flight to a suggested seat, and picking it](docs/media/seat-preview.gif)

The recording uses a repeatable 500-seat event fixture. In the running app, **Find 4 together** ranks available blocks within a row. Preview a seat, pin its view, then move to a neighbour to compare. A pick stays local until the visitor chooses **Hold my seats**. Existing holds and sales appear in other sessions through server-sent events.

The film on the auditorium screen is from *Sintel* by the Blender Foundation. [Media credits and licences](frontend/README.md#media-credits)

## Engineering notes

- **Drawing 500 seats.** Four chair models share geometry and upholstery textures across instances. Each model uses one draw for cushions and one for its frame, for up to eight seat draws per scene pass. Distant people share one additional draw. Nearby upright and reclining figures each use up to ten batches for body parts, hairstyles and refreshments. The combined upper bound is 29 batches for chairs and people. The room, labels and post-processing add separate draws.
- **Sightlines and groups.** Rows rise enough for the seated eye to clear the eyes in front by 120 mm along the line to the bottom of the screen. The group finder evaluates each seat’s screen angle, horizontal offset and upward tilt. It rejects occupied seats, numbering gaps and aisle crossings. View ratings express the app’s seating preference.
- **GPU work.** An earlier dust effect updated particle positions on the CPU and uploaded them every frame. The implementation records a Windows integrated-graphics stall on that path. The current shader keeps particle seeds on the GPU and advances a time uniform. Audience gestures use the same approach. The hall pauses offscreen, limits resolution on phones and displays a still for reduced motion.
- **Verification.** Browser tests compare the desktop seat view and phone overview against Chromium screenshots and exercise a live hold arriving during selection. The booking benchmarks report hold latency, success and conflict counts, and database invariants. [Local k6 results](benchmarks/RESULTS.md)

## Repository layout

| Folder        | What                                      | Hosting target |
| ------------- | ----------------------------------------- | ----------- |
| `backend/`    | Node.js + Express + TypeScript API/worker | Render      |
| `frontend/`   | Next.js + React Three Fiber (3D seat map) | Vercel      |
| `docs/`       | Plan and design docs                      |             |
| `load/`       | k6 load-test scripts and invariant checks |             |
| `benchmarks/` | Hold-strategy benchmark results           |             |

Each app is **self-contained**: its own `package.json`, lockfile, lint config and `.env`.
Run every command from inside that folder. Frontend setup is in
[frontend/README.md](frontend/README.md).

## Backend: local setup (no Docker)

Requirements: Node 22, pnpm 10, [Memurai](https://www.memurai.com/) (Redis-compatible, for
Windows: `winget install Memurai.MemuraiDeveloper` from an **admin** terminal), and a
[Supabase](https://supabase.com/) project.

```bash
cd backend
pnpm install
cp .env.example .env     # set DATABASE_URL to your Supabase "Session pooler" string + ?sslmode=no-verify
pnpm db:migrate && pnpm db:seed   # schema + demo data (schema `public`)
pnpm dev                          # API with hot reload on :3000
curl localhost:3000/health/ready  # {"status":"ok", ...}
pnpm test                         # tests use their own schema `kursi_test` on the same database
pnpm lint && pnpm typecheck
```

### Try the API

```bash
B=localhost:3000; EV=00000000-0000-4000-8000-000000000001   # the seeded demo event

# 1. Log in (dev login: any name, user created on first use)
TOKEN=$(curl -s -X POST $B/auth/dev-login -H 'content-type: application/json' \
  -d '{"name":"asha"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')

# 2. Look at the seat map and pick an available seat id
curl -s $B/events/$EV/seats

# 3. Hold it (2 minutes). Idempotency-Key makes retries safe: same key = same booking.
curl -s -X POST $B/bookings -H "authorization: Bearer $TOKEN" \
  -H 'idempotency-key: my-first-hold' -H 'content-type: application/json' \
  -d "{\"eventId\":\"$EV\",\"seatIds\":[\"<seat id>\"]}"

# 4. Check or cancel it
curl -s $B/bookings/<booking id> -H "authorization: Bearer $TOKEN"
curl -s -X DELETE $B/bookings/<booking id> -H "authorization: Bearer $TOKEN"
```

| Method | Path                     | Notes                                                   |
| ------ | ------------------------ | ------------------------------------------------------- |
| POST   | `/auth/dev-login`        | `{ "name" }` → bearer token                             |
| GET    | `/events`, `/events/:id` |                                                         |
| GET    | `/events/:id/seats`      | seat map: `available` / `held` / `sold`                 |
| POST   | `/bookings`              | hold seats; needs `Authorization` and `Idempotency-Key` |
| GET    | `/bookings/:id`          | owner only                                              |
| DELETE | `/bookings/:id`          | cancel a hold (idempotent)                              |

Switch the hold approach with `HOLD_STRATEGY=pg-lock` (A1), `pg-insert` (A2), or `redis` (B) in `backend/.env`. Redis reservations are a fast filter; PostgreSQL remains the final authority. A Redis conflict returns retryable `SEAT_BUSY`, and a Redis outage returns 503 for strategy B.

Run the expiry worker in a second terminal from `backend/`:

```bash
pnpm dev:worker
```

The worker processes delayed expiry jobs and runs a periodic sweeper. If a job cannot be scheduled or Redis loses its data, lazy expiry on the next hold still protects seat availability. When a Redis key blocks a request, the API checks PostgreSQL and removes it if its booking is known to have ended. A key whose booking never committed expires after the hold duration plus a 15-second grace period.

### Optional rate limits and metrics

Set `ENABLE_RATE_LIMIT=true` to apply per-IP and per-user booking limits using Redis. When enabled, Redis failure produces a 503. `TRUST_PROXY` defaults to `false`; enable it only if all API traffic goes through a trusted reverse proxy.

Set `ENABLE_METRICS=true` to expose `/metrics` in Prometheus format. Restrict access to this endpoint using a private network or reverse proxy before exposing the API publicly. These are initial HTTP and hold metrics; the planned dashboard is not yet implemented.

### Load testing

`load/k6/holds.js` contains the initial rush and hot-seat scenarios. It requires an explicitly confirmed isolated database, because it creates users and bookings. Do **not** run it against the shared development database. The harness is not a replacement for the planned full benchmark; no benchmark results have been collected yet. See `benchmarks/RESULTS.md`.
