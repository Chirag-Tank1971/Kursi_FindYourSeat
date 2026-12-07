# Kursi

A high-traffic event booking system, built to demonstrate concurrency control, consistency,
payments and observability. _Kursi_ (कुर्सी) means "seat".

> Work in progress, built in phases. See [docs/PLAN.md](docs/PLAN.md) for the full plan and
> [DECISIONS.md](DECISIONS.md) for the reasoning behind each choice.

## Quickstart

Requirements: Docker, Node 22, pnpm 10.

```bash
cp .env.example .env
docker compose up -d --build        # postgres, redis, migrations, seed, api
curl localhost:3000/health/ready    # {"status":"ok", ...}
```

## Development

```bash
pnpm install
docker compose up -d postgres redis
pnpm db:migrate && pnpm db:seed
pnpm dev                 # API with hot reload on :3000
pnpm test                # unit + integration tests (real Postgres/Redis)
pnpm lint && pnpm typecheck
```
