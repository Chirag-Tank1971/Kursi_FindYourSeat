import { Router } from 'express';
import { z } from 'zod';

const results = z.object({
  results: z.array(
    z.object({
      id: z.number().int().positive(),
      title: z.string().min(1),
      poster_path: z.string().nullable(),
      release_date: z.string(),
    }),
  ),
});

export function upcomingRouter(token?: string): Router {
  const router = Router();
  let cache: { until: number; movies: z.infer<typeof results>['results'] } | undefined;
  let pending: Promise<z.infer<typeof results>['results']> | undefined;
  const load = async () => {
    const now = new Date();
    const tomorrow = new Date(now.getTime() + 86400000).toISOString().slice(0, 10);
    const end = new Date(now.getTime() + 180 * 86400000).toISOString().slice(0, 10);
    const discover = async (country: string, language: string) => {
      const url = new URL('https://api.themoviedb.org/3/discover/movie');
      url.search = new URLSearchParams({
        region: 'IN',
        language: 'en-US',
        sort_by: 'popularity.desc',
        include_adult: 'false',
        with_release_type: '2|3',
        'release_date.gte': tomorrow,
        'release_date.lte': end,
        with_origin_country: country,
        with_original_language: language,
      }).toString();
      let response: Response | undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          response = await fetch(url, {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(10000),
          });
          if (response.ok || response.status < 500) break;
        } catch {
          if (attempt === 1) throw new Error('TMDB connection failed');
        }
      }
      if (!response?.ok) throw new Error('TMDB unavailable');
      return results
        .parse(await response.json())
        .results.filter(
          (movie) =>
            /^\d{4}-\d{2}-\d{2}$/.test(movie.release_date) &&
            movie.release_date >= tomorrow &&
            movie.release_date <= end,
        );
    };
    const [indian, american] = await Promise.allSettled([
      discover('IN', 'hi'),
      discover('US', 'en'),
    ]);
    if (indian.status === 'rejected' && american.status === 'rejected')
      throw new Error('TMDB unavailable');
    const hindi = indian.status === 'fulfilled' ? indian.value : [];
    const english = american.status === 'fulfilled' ? american.value : [];
    const movies = [
      ...new Map(
        Array.from({ length: 4 }, (_, i) => [hindi[i], english[i]])
          .flat()
          .filter((movie): movie is NonNullable<typeof movie> => !!movie)
          .map((movie) => [movie.id, movie]),
      ).values(),
    ];
    cache = { until: Date.now() + 60 * 60 * 1000, movies };
    return movies;
  };
  router.get('/movies/upcoming', async (_req, res) => {
    if (!token) {
      res.status(503).json({ error: 'Movie catalogue unavailable' });
      return;
    }
    try {
      if (cache && cache.until > Date.now()) {
        res.json({ movies: cache.movies });
        return;
      }
      pending ??= load().finally(() => {
        pending = undefined;
      });
      res.json({ movies: await pending });
    } catch {
      if (cache) res.json({ movies: cache.movies });
      else res.status(503).json({ error: 'Movie catalogue unavailable' });
    }
  });
  return router;
}
