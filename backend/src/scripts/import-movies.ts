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
    }),
  ),
});

/** Imports independent fictional screenings; never alters an existing booking or seat. */
export async function importMovies(db: Pool, token: string): Promise<number> {
  // Language and country are useful approximations, not authoritative labels
  // for an industry. Limit by Indian theatrical release, not streaming dates.
  const today = new Date();
  const since = new Date(today.getTime() - 120 * 24 * 60 * 60 * 1000);
  const date = (value: Date) => value.toISOString().slice(0, 10);
  const discover = async (country: string, language: string) => {
    const url = new URL('https://api.themoviedb.org/3/discover/movie');
    const filters = {
      region: 'IN',
      language: 'en-US',
      page: '1',
      include_adult: 'false',
      include_video: 'false',
      sort_by: 'popularity.desc',
      with_release_type: '2|3',
      'release_date.gte': date(since),
      'release_date.lte': date(today),
      with_origin_country: country,
      with_original_language: language,
    };
    url.search = new URLSearchParams(filters).toString();
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`TMDB request failed (${response.status})`);
    return responseSchema.parse(await response.json()).results;
  };
  const [hindi, english] = await Promise.all([discover('IN', 'hi'), discover('US', 'en')]);
  // Alternate categories and avoid importing the same co-production twice.
  const movies = [
    ...new Map(
      Array.from({ length: 4 }, (_, i) => [hindi[i], english[i]])
        .flat()
        .filter((movie): movie is NonNullable<typeof movie> => !!movie)
        .map((movie) => [movie.id, movie]),
    ).values(),
  ];
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    for (const [index, movie] of movies.entries()) {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO events (name, venue, starts_at, sale_opens_at, status, tmdb_movie_id, movie_poster_path, movie_overview, movie_release_date)
         VALUES ($1, 'Kursi Arena, Mumbai', now() + ($2 + 1) * interval '1 day', now() - interval '1 hour', 'on_sale', $3, $4, $5, $6)
         ON CONFLICT (tmdb_movie_id) DO UPDATE SET movie_poster_path = EXCLUDED.movie_poster_path,
           movie_overview = EXCLUDED.movie_overview, movie_release_date = EXCLUDED.movie_release_date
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
    .then((count) => process.stdout.write(`Imported ${count} demo screenings.\n`))
    .catch((error: unknown) => {
      process.stderr.write(
        `Movie import failed: ${error instanceof Error ? error.message : 'unknown error'}\n`,
      );
      process.exitCode = 1;
    })
    .finally(() => void db.end());
}
