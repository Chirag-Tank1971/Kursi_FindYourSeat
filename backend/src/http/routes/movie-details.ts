import { Router } from 'express';
import { z } from 'zod';

const movieSchema = z.object({
  title: z.string(),
  overview: z.string().nullish(),
  runtime: z.number().nullish(),
  original_language: z.string().nullish(),
  vote_average: z.number().nullish(),
  vote_count: z.number().nullish(),
  tagline: z.string().nullish(),
  release_date: z.string().nullish(),
  status: z.string().nullish(),
  original_title: z.string().nullish(),
  backdrop_path: z.string().nullish(),
  poster_path: z.string().nullish(),
  budget: z.number().nullish(),
  revenue: z.number().nullish(),
  production_countries: z.array(z.object({ name: z.string() })).nullish(),
  production_companies: z.array(z.object({ name: z.string() })).nullish(),
  spoken_languages: z.array(z.object({ english_name: z.string() })).nullish(),
  genres: z.array(z.object({ name: z.string() })).nullish(),
  credits: z
    .object({
      cast: z.array(z.object({ name: z.string(), character: z.string().nullish() })).nullish(),
      crew: z.array(z.object({ name: z.string(), job: z.string() })).nullish(),
    })
    .nullish(),
});

export function movieDetailsRouter(token?: string): Router {
  const router = Router();
  const cache = new Map<string, { expires: number; value: object }>();
  router.get('/movies/:id/details', async (req, res) => {
    if (!/^[1-9]\d{0,9}$/.test(req.params.id)) {
      res.status(400).json({ error: 'Invalid movie ID' });
      return;
    }
    if (!token) {
      res.status(503).json({ error: 'Movie details unavailable' });
      return;
    }
    const cached = cache.get(req.params.id);
    if (cached && cached.expires > Date.now()) {
      res.json(cached.value);
      return;
    }
    try {
      const url = new URL(`https://api.themoviedb.org/3/movie/${req.params.id}`);
      url.searchParams.set('append_to_response', 'credits');
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) {
        res
          .status(response.status === 404 ? 404 : 503)
          .json({ error: 'Movie details unavailable' });
        return;
      }
      const movie = movieSchema.parse(await response.json());
      const value = {
        title: movie.title,
        originalTitle: movie.original_title || null,
        tagline: movie.tagline || null,
        releaseDate: movie.release_date || null,
        status: movie.status || null,
        backdropPath: movie.backdrop_path || null,
        posterPath: movie.poster_path || null,
        budget: movie.budget || null,
        revenue: movie.revenue || null,
        countries: (movie.production_countries ?? []).map((item) => item.name),
        companies: (movie.production_companies ?? []).map((item) => item.name),
        spokenLanguages: (movie.spoken_languages ?? []).map((item) => item.english_name),
        overview: movie.overview || null,
        runtime: movie.runtime || null,
        language: movie.original_language || null,
        rating: movie.vote_count ? movie.vote_average : null,
        voteCount: movie.vote_count || 0,
        genres: (movie.genres ?? []).map((item) => item.name),
        cast: (movie.credits?.cast ?? []).slice(0, 20),
        directors: (movie.credits?.crew ?? [])
          .filter((person) => person.job === 'Director')
          .map((person) => person.name),
      };
      if (cache.size >= 100) cache.delete(cache.keys().next().value!);
      cache.set(req.params.id, { expires: Date.now() + 3600000, value });
      res.json(value);
    } catch {
      res.status(503).json({ error: 'Movie details unavailable' });
    }
  });
  return router;
}
