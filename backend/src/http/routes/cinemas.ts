import { Router } from 'express';
import { z } from 'zod';
import type { Pool } from 'pg';

// Every language and format a film can be offered in (the frontend's
// release-options.ts picks which ones apply to each film).
const SCREENING_LANGUAGES = [
  'English',
  'Hindi',
  'Tamil',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Marathi',
  'Bengali',
  'Punjabi',
  'Gujarati',
  'Odia',
  'Korean',
  'Japanese',
  'Mandarin',
  'Cantonese',
  'Spanish',
  'French',
  'German',
  'Italian',
  'Portuguese',
  'Russian',
  'Thai',
  'Indonesian',
  'Turkish',
] as const;
const SCREENING_FORMATS = ['2D', '3D', 'IMAX', '4DX'] as const;

const citySchema = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[\p{L}\p{M}\s.'-]+$/u);
const placesSchema = z.object({
  places: z
    .array(
      z.object({
        id: z.string(),
        displayName: z.object({ text: z.string() }),
        formattedAddress: z.string().optional(),
      }),
    )
    .optional(),
});

export function cinemasRouter(key?: string, db?: Pool): Router {
  const router = Router();
  router.post('/cinemas/nearby', async (req, res) => {
    const location = z
      .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
      .safeParse(req.body);
    if (!location.success) {
      res.status(400).json({ error: 'Invalid location.' });
      return;
    }
    if (!key) {
      res.status(503).json({ error: 'Cinema search is not configured.' });
      return;
    }
    try {
      const response = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': key,
          'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress',
        },
        body: JSON.stringify({
          includedTypes: ['movie_theater'],
          maxResultCount: 20,
          rankPreference: 'DISTANCE',
          locationRestriction: { circle: { center: location.data, radius: 20000 } },
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error('Places unavailable');
      const data = placesSchema.parse(await response.json());
      res.json({
        cinemas: (data.places ?? []).map((place) => ({
          id: place.id,
          name: place.displayName.text,
          address: place.formattedAddress ?? '',
        })),
      });
    } catch {
      res.status(503).json({ error: 'Nearby cinema search is temporarily unavailable.' });
    }
  });
  router.get('/cinemas', async (req, res) => {
    const city = citySchema.safeParse(req.query.city);
    const state = req.query.state ? citySchema.safeParse(req.query.state) : null;
    if (!city.success) {
      res.status(400).json({ error: 'Enter a valid city name.' });
      return;
    }
    if (state && !state.success) {
      res.status(400).json({ error: 'Enter a valid state name.' });
      return;
    }
    if (!key) {
      res.status(503).json({ error: 'Cinema search is not configured.' });
      return;
    }
    try {
      const response = await fetch('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': key,
          'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress',
        },
        body: JSON.stringify({
          textQuery: `cinemas in ${city.data}, ${state?.success ? state.data + ', ' : ''}India`,
          includedType: 'movie_theater',
          regionCode: 'IN',
          pageSize: 20,
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error('Places unavailable');
      const data = placesSchema.parse(await response.json());
      res.json({
        cinemas: (data.places ?? []).map((place) => ({
          id: place.id,
          name: place.displayName.text,
          address: place.formattedAddress ?? '',
        })),
      });
    } catch {
      res.status(503).json({ error: 'Cinema search is temporarily unavailable.' });
    }
  });
  router.post('/cinemas/demo-screening', async (req, res) => {
    const parsed = z
      .object({
        eventId: z.uuid(),
        placeId: z.string().regex(/^[A-Za-z0-9_-]{5,200}$/),
        city: citySchema,
        language: z.enum(SCREENING_LANGUAGES),
        format: z.enum(SCREENING_FORMATS),
        showtime: z.iso.datetime({ offset: true }),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid screening request.' });
      return;
    }
    if (!key || !db) {
      res.status(503).json({ error: 'Cinema search is not configured.' });
      return;
    }
    const { eventId, placeId, city, language, format, showtime } = parsed.data;
    const time = new Date(showtime);
    if (time.getTime() <= Date.now() || time.getTime() > Date.now() + 8 * 86400000) {
      res.status(400).json({ error: 'Choose a future demo showtime within the next week.' });
      return;
    }
    try {
      const place = await fetch(
        `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`,
        {
          headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'id,types' },
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!place.ok) {
        res.status(503).json({ error: 'Could not verify cinema.' });
        return;
      }
      const verified = z
        .object({ id: z.string(), types: z.array(z.string()) })
        .parse(await place.json());
      if (verified.id !== placeId || !verified.types.includes('movie_theater')) {
        res.status(400).json({ error: 'Choose a valid cinema.' });
        return;
      }
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO events (name, venue, starts_at, sale_opens_at, status, high_demand, max_seats_per_booking, movie_poster_path, movie_overview, movie_release_date, demo_source_event_id, demo_cinema_place_id, demo_language, demo_format)
          SELECT name, $3, $4::timestamptz, now() - interval '1 hour', 'on_sale', false, max_seats_per_booking, movie_poster_path, movie_overview, movie_release_date, id, $2, $5, $6
          FROM events WHERE id = $1 AND demo_source_event_id IS NULL AND status = 'on_sale'
          ON CONFLICT (demo_source_event_id, demo_cinema_place_id, starts_at, demo_language, demo_format) WHERE demo_source_event_id IS NOT NULL DO NOTHING RETURNING id`,
          [
            eventId,
            placeId,
            `Kursi demo hall · ${city} · ${language} ${format}`,
            showtime,
            language,
            format,
          ],
        );
        const existing =
          inserted.rows[0] ??
          (
            await client.query<{ id: string }>(
              'SELECT id FROM events WHERE demo_source_event_id = $1 AND demo_cinema_place_id = $2 AND starts_at = $3 AND demo_language = $4 AND demo_format = $5',
              [eventId, placeId, showtime, language, format],
            )
          ).rows[0];
        if (!existing) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Screening not available.' });
          return;
        }
        await client.query(
          `INSERT INTO seats (event_id, section, row_label, seat_number, price_paise, category)
          SELECT $1, section, row_label, seat_number, price_paise, category FROM seats WHERE event_id = $2
          ON CONFLICT ON CONSTRAINT seats_unique_position DO NOTHING`,
          [existing.id, eventId],
        );
        await client.query('COMMIT');
        res.json({ eventId: existing.id });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    } catch {
      res.status(503).json({ error: 'Could not prepare demo screening.' });
    }
  });
  return router;
}
