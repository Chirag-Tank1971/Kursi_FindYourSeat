# Kursi frontend

The Next.js frontend connects to the Kursi API for event discovery, 3D and list seat selection, live availability, holds, and simulated checkout. No real payment is taken.

## Run locally

Use Node.js 22.12 or later and start PostgreSQL and Redis. Configure `backend/.env` from `backend/.env.example`, including `DATABASE_URL`, `REDIS_URL`, a random `JWT_SECRET`, `ENABLE_DEV_LOGIN=true`, and `ENABLE_FAKE_PAYMENTS=true`. If you use high-demand events, also set `ENABLE_WAITING_ROOM_WORKER=true`.

From PowerShell, run the following once from the backend directory (migrations apply to the configured database):

```powershell
cd D:\Personal\Kursi\backend
pnpm install
pnpm db:migrate
pnpm db:seed
```

Start the API and worker in separate terminals with `pnpm dev` and `pnpm dev:worker`. In a third terminal:

```powershell
cd D:\Personal\Kursi\frontend
npm install
npm run dev
```

Open http://localhost:3001. The frontend proxies `/api` to `http://127.0.0.1:3000` by default; set `BACKEND_URL` in `frontend/.env.local` before starting Next.js if your API is elsewhere.

To try live updates, open the event in two separate browser sessions and hold a seat in one. The other session should show it as unavailable. If the stream disconnects, the seat map continues to refresh periodically.

Each demo session gets a separate, randomly generated identity even when visitors choose the same display name. The session is kept in the current browser tab; signing out or clearing its session storage loses access to its bookings. For a public demo, use `ENABLE_DEMO_MODE=true`, leave `ENABLE_DEV_LOGIN=false`, and set `ENABLE_FAKE_PAYMENTS=true`. The name-only development login is unavailable in production.

## Checks

Run `npm run typecheck` and `npm test` in this directory. Backend checks are documented in the backend package scripts.

To run the browser regression suite on Windows, run `npm run build`, `npx playwright install chromium`, then `npm run test:visual`. Playwright starts the production frontend on port 3117 and supplies a deterministic event and seat stream. The checked-in image baselines use Windows Chromium with software rendering, matching the frontend CI job.

## Media credits

The 3D cinema plays the **Sintel** trailer, (c) Blender Foundation, [durian.blender.org](https://durian.blender.org/), licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) (`public/media/`). Fabric, leather, carpet and linen relief textures are from [Poly Haven](https://polyhaven.com/) (`velour_velvet`, `leather_red_02`, `dirty_carpet`, `rough_linen`), CC0, resized to 512 px (`public/textures/`).
