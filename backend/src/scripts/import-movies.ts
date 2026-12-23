import { z } from 'zod';
import type { Pool } from 'pg';
import { loadConfig } from '../config/env';
import { createPool } from '../infra/db';
import { createLogger } from '../infra/logger';

const responseSchema = z.object({
  results: z.array(
    z.object({
      id: z.number().int().positive(),
      title: z.string().min(1).max(200),
      overview: z.string().default(''),
      poster_path: z.string().nullable(),
      release_date: z.string().default(''),
      original_language: z.string().default(''),
    }),
  ),
});
type Movie = z.infer<typeof responseSchema>['results'][number];

/** How many films the home page shows. */
const SHOWING = 8;
const INDIAN = ['hi', 'te', 'ta', 'ml', 'kn', 'mr', 'bn', 'pa', 'gu'];

/**
 * Some networks (several Indian ISPs among them) reset connections to TMDB
 * now and then, so each request gets a few tries. TMDB's own errors (4xx)
 * are returned at once; only dropped connections and 5xx are retried.
 */
export async function tmdbFetch(url: URL, token: string, tries = 4): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      });
      if (response.status < 500 || attempt >= tries) return response;
    } catch (error) {
      if (attempt >= tries) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
  }
}

/** TMDB's list of films in Indian cinemas now, most popular first. */
async function nowPlaying(token: string): Promise<Movie[]> {
  const pages = await Promise.all(
    [1, 2, 3].map(async (page) => {
      const url = new URL('https://api.themoviedb.org/3/movie/now_playing');
      url.search = new URLSearchParams({
        region: 'IN',
        language: 'en-US',
        page: String(page),
      }).toString();
      const response = await tmdbFetch(url, token);
      if (!response.ok) throw new Error(`TMDB request failed (${response.status})`);
      return responseSchema.parse(await response.json()).results;
    }),
  );
  return [...new Map(pages.flat().map((movie) => [movie.id, movie])).values()];
}

/**
 * Indian-language and English films taken in turn, so the list has both;
 * whichever side runs short, the other fills the rest.
 */
export function pickShowing(movies: Movie[], count = SHOWING): Movie[] {
  const indian = movies.filter((movie) => INDIAN.includes(movie.original_language));
  const english = movies.filter((movie) => movie.original_language === 'en');
  const picked: Movie[] = [];
  for (let i = 0; picked.length < count && (i < indian.length || i < english.length); i++) {
    for (const movie of [indian[i], english[i]])
      if (movie && picked.length < count) picked.push(movie);
  }
  return picked;
}

/**
 * Brings the "Showing now" list up to date with what is in cinemas: adds new
 * films, gives listed films a screening date in the coming days if theirs has
 * passed, and closes films that have left cinemas. Bookings and seats are
 * never changed; a closed film just stops being listed and sold.
 */
export async function importMovies(db: Pool, token: string): Promise<number> {
  const movies = pickShowing(await nowPlaying(token));
  // An empty answer is more likely a TMDB hiccup than every cinema closing.
  if (!movies.length) throw new Error('TMDB returned no films in cinemas');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    for (const [index, movie] of movies.entries()) {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO events (name, venue, starts_at, sale_opens_at, status, tmdb_movie_id, movie_poster_path, movie_overview, movie_release_date)
         VALUES ($1, 'Kursi Arena, Mumbai', date_trunc('day', now()) + ($2 + 1) * interval '1 day' + interval '12 hours 30 minutes', now() - interval '1 hour', 'on_sale', $3, $4, $5, $6)
         ON CONFLICT (tmdb_movie_id) DO UPDATE SET name = EXCLUDED.name, status = 'on_sale',
           movie_poster_path = EXCLUDED.movie_poster_path, movie_overview = EXCLUDED.movie_overview,
           movie_release_date = EXCLUDED.movie_release_date,
           starts_at = CASE WHEN events.starts_at <= now() + interval '1 day' THEN EXCLUDED.starts_at ELSE events.starts_at END
         RETURNING id`,
        [movie.title, index, movie.id, movie.poster_path, movie.overview, movie.release_date],
      );
      await client.query(
        `INSERT INTO seats (event_id, section, row_label, seat_number, price_paise, category)
         SELECT $1, s.section, chr(64 + r), n, s.price,
           CASE WHEN s.section IN ('D', 'E') THEN 'classic' WHEN r >= 9 THEN 'recliner'
                WHEN r >= 5 THEN 'premium' ELSE 'prime' END
         FROM unnest($2::text[], $3::int[]) AS s(section, price)
         CROSS JOIN generate_series(1, 10) r CROSS JOIN generate_series(1, 10) n
         ON CONFLICT ON CONSTRAINT seats_unique_position DO NOTHING`,
        [rows[0]!.id, ['A', 'B', 'C', 'D', 'E'], [499900, 349900, 249900, 149900, 99900]],
      );
    }
    // Films no longer in cinemas (only imported ones; demo screenings made
    // from them keep their own rows and bookings).
    await client.query(
      `UPDATE events SET status = 'closed'
       WHERE tmdb_movie_id IS NOT NULL AND demo_source_event_id IS NULL
         AND status = 'on_sale' AND NOT (tmdb_movie_id = ANY($1::int[]))`,
      [movies.map((movie) => movie.id)],
    );
    await client.query('COMMIT');
    return movies.length;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  const config = loadConfig();
  if (!config.TMDB_READ_ACCESS_TOKEN) throw new Error('Set TMDB_READ_ACCESS_TOKEN in backend/.env');
  const db = createPool(config, createLogger(config));
  importMovies(db, config.TMDB_READ_ACCESS_TOKEN)
    .then((count) => process.stdout.write(`Showing now: ${count} films in cinemas.\n`))
    .catch((error: unknown) => {
      process.stderr.write(
        `Movie import failed: ${error instanceof Error ? error.message : 'unknown error'}\n`,
      );
      process.exitCode = 1;
    })
    .finally(() => void db.end());
}
