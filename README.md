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

Requirements: Node 22, pnpm 10, PostgreSQL (local, for tests), [Memurai](https://www.memurai.com/)
(Redis-compatible, for Windows), and a [Supabase](https://supabase.com/) project (dev database).

```bash
cd backend
pnpm install
cp .env.example .env     # then set DATABASE_URL to your Supabase "Session pooler" string
```

Test database (local Postgres). Run once as a superuser in psql or pgAdmin:

```sql
CREATE ROLE kursi LOGIN PASSWORD 'kursi';
CREATE DATABASE kursi_test OWNER kursi;
```

Then:

```bash
pnpm db:migrate && pnpm db:seed   # schema + demo data on Supabase
pnpm dev                          # API with hot reload on :3000
curl localhost:3000/health/ready  # {"status":"ok", ...}
pnpm test                         # unit + integration tests (local Postgres + Memurai)
pnpm lint && pnpm typecheck
```

## Optional: everything in Docker

From the repository root:

```bash
docker compose up -d --build      # postgres, redis, migrations, seed, api
```
