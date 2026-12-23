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

To search for cinemas in Indian cities, enable Google Places API (New), configure a server-restricted `GOOGLE_PLACES_API_KEY` in `backend/.env`, and run `pnpm db:migrate`. Google Places charges may apply. After choosing a movie, users select a demo language and format, enter a state and city, and choose a date, cinema and simulated showtime. Searching does not require login; creating the demo screening does. Each movie, cinema, date, time, language and format has its own demo seat inventory. The selected business name comes from Google Places; the booking uses a fictional Kursi demo hall and simulated payments. The app stores only the Google place ID, not Google-provided names or addresses. Language, format and showtimes are examples, not actual cinema listings.

The optional location button asks the browser for permission, then sends coordinates to the backend and Google Places to search within 20 km. Coordinates are not stored by Kursi. Browsers require HTTPS (or localhost) for location access. State and city suggestions cover major destinations and allow manual entry.

To list the films in Indian cinemas now, set `TMDB_READ_ACCESS_TOKEN` in `backend/.env` and run `pnpm db:migrate`. The worker (`pnpm dev:worker`) then refreshes "Showing now" from TMDB's now-playing list for India when it starts and every 6 hours: up to eight films, Indian-language and English in turn. Films that leave cinemas are closed and drop off the list, and a listed film whose demo date has passed gets a new one. `pnpm movies:import` runs the same refresh once by hand. Existing bookings and seats are never changed. Screening dates and payments are simulated, and the token stays on the backend.

To try live updates, open the event in two separate browser sessions and hold a seat in one. The other session should show it as unavailable. If the stream disconnects, the seat map continues to refresh periodically.

Each demo session gets a separate, randomly generated identity even when visitors choose the same display name. The session is kept in the current browser tab; signing out or clearing its session storage loses access to its bookings. For a public demo, use `ENABLE_DEMO_MODE=true`, leave `ENABLE_DEV_LOGIN=false`, and set `ENABLE_FAKE_PAYMENTS=true`. The name-only development login is unavailable in production.

## Checks

Run `npm run typecheck` and `npm test` in this directory. Backend checks are documented in the backend package scripts.

To run the browser regression suite on Windows, run `npm run build`, `npx playwright install chromium`, then `npm run test:visual`. Playwright starts the production frontend on port 3117 and supplies a deterministic event and seat stream. The checked-in image baselines use Windows Chromium with software rendering, matching the frontend CI job.

## Media credits

The TMDB logo is by Travis Bell, sourced from [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Tmdb.new.logo.svg), licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); the logo is unmodified.

The 3D cinema plays the **Sintel** trailer, (c) Blender Foundation, [durian.blender.org](https://durian.blender.org/), licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) (`public/media/`). Fabric, leather, carpet and linen relief textures are from [Poly Haven](https://polyhaven.com/) (`velour_velvet`, `leather_red_02`, `dirty_carpet`, `rough_linen`), CC0, resized to 512 px (`public/textures/`). The heathered seat fabric (`seat-fabric*.webp`) was generated for this project.
