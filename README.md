# Kursi

A high-traffic event booking system, built to demonstrate concurrency control, consistency,
payments and observability. _Kursi_ (कुर्सी) means "seat".

> Work in progress, built in phases. See [docs/PLAN.md](docs/PLAN.md) for the full plan and
> [DECISIONS.md](DECISIONS.md) for the reasoning behind each choice.

## Local setup (no Docker)

Requirements: Node 22, pnpm 10, PostgreSQL (local, for tests), [Memurai](https://www.memurai.com/)
(Redis-compatible, for Windows), and a [Supabase](https://supabase.com/) project (dev database).

1. **Install dependencies:** `pnpm install`
2. **Environment:** `cp .env.example .env`, then set `DATABASE_URL` to your Supabase
   _Session pooler_ connection string.
3. **Test database** (local Postgres). Run once as a superuser in psql or pgAdmin:
   ```sql
   CREATE ROLE kursi LOGIN PASSWORD 'kursi';
   CREATE DATABASE kursi_test OWNER kursi;
   ```
4. **Schema and demo data** (on Supabase): `pnpm db:migrate && pnpm db:seed`
5. **Run:**
   ```bash
   pnpm dev                          # API with hot reload on :3000
   curl localhost:3000/health/ready  # {"status":"ok", ...}
   pnpm test                         # unit + integration tests (local Postgres + Memurai)
   pnpm lint && pnpm typecheck
   ```

## Optional: everything in Docker

```bash
docker compose up -d --build        # postgres, redis, migrations, seed, api
```
