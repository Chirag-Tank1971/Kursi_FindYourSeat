# Kursi

A high-traffic event booking system, built to demonstrate concurrency control, consistency,
payments and observability. _Kursi_ (कुर्सी) means "seat".

> Work in progress, built in phases. See [docs/PLAN.md](docs/PLAN.md) for the full plan and
> [DECISIONS.md](DECISIONS.md) for the reasoning behind each choice.

## Repository layout

| Folder      | What                                      | Deployed to |
| ----------- | ----------------------------------------- | ----------- |
| `backend/`  | Node.js + Express + TypeScript API/worker | Render      |
| `frontend/` | Next.js + Tailwind (Phase 8)              | Vercel      |
| `docs/`     | Plan and design docs                      |             |
| `infra/`    | Config for optional Docker services       |             |

Each app is **self-contained**: its own `package.json`, lockfile, lint config and `.env`.
Run every command from inside that folder.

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

Switch the hold approach with `HOLD_STRATEGY=pg-lock` (A1) or `pg-insert` (A2) in `backend/.env`.

## Optional: everything in Docker

From the repository root:

```bash
docker compose up -d --build      # postgres, redis, migrations, seed, api
```
