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

## Optional: everything in Docker

From the repository root:

```bash
docker compose up -d --build      # postgres, redis, migrations, seed, api
```
