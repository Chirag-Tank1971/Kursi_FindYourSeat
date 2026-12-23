import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { BookingErrors } from '../../modules/bookings/errors';

const eventParams = z.object({ id: z.uuid() });

export type SeatState = 'available' | 'held' | 'sold';

export function eventsRouter(deps: { db: Pool }): Router {
  const router = Router();

  router.get('/events', async (_req, res) => {
    const { rows } = await deps.db.query(
      `SELECT id, name, venue, starts_at AS "startsAt", sale_opens_at AS "saleOpensAt",
              status, high_demand AS "highDemand", max_seats_per_booking AS "maxSeatsPerBooking",
              tmdb_movie_id AS "tmdbMovieId", movie_poster_path AS "moviePosterPath",
              movie_overview AS "movieOverview", movie_release_date AS "movieReleaseDate"
       FROM events
       -- Only shows you can still book: past and closed ones drop off the list.
       WHERE status = 'on_sale' AND starts_at > now() AND demo_source_event_id IS NULL
       ORDER BY starts_at`,
    );
    res.json({ events: rows });
  });

  router.get('/events/:id', async (req, res) => {
    const { id } = eventParams.parse(req.params);
    const { rows } = await deps.db.query(
      `SELECT id, name, venue, starts_at AS "startsAt", sale_opens_at AS "saleOpensAt",
              status, high_demand AS "highDemand", max_seats_per_booking AS "maxSeatsPerBooking",
              movie_poster_path AS "moviePosterPath", movie_overview AS "movieOverview", movie_release_date AS "movieReleaseDate"
       FROM events WHERE id = $1 AND status <> 'draft'`,
      [id],
    );
    if (!rows[0]) throw BookingErrors.eventNotFound();
    res.json(rows[0]);
  });

  /**
   * The seat map. A seat's state comes from its active booking_seats row:
   * no row = available; CONFIRMED = sold; an unexpired hold = held.
   * An overdue hold shows as available even before cleanup ran, matching
   * what the hold endpoints will allow (they expire it lazily).
   */
  router.get('/events/:id/seats', async (req, res) => {
    const { id } = eventParams.parse(req.params);
    const { rows } = await deps.db.query<{
      id: string;
      section: string;
      row: string;
      number: number;
      pricePaise: number;
      category: string;
      state: SeatState;
    }>(
      `SELECT s.id, s.section, s.row_label AS row, s.seat_number AS number,
              s.price_paise AS "pricePaise", s.category,
              CASE
                WHEN b.status = 'CONFIRMED' THEN 'sold'
                WHEN b.status IN ('HELD', 'PAYMENT_PENDING') AND b.expires_at > now() THEN 'held'
                ELSE 'available'
              END AS state
       FROM seats s
       -- Same visibility rule as the other event routes: drafts are not public.
       JOIN events e ON e.id = s.event_id AND e.status <> 'draft'
       LEFT JOIN booking_seats bs
              ON bs.seat_id = s.id AND bs.event_id = s.event_id AND bs.status = 'active'
       LEFT JOIN bookings b ON b.id = bs.booking_id
       WHERE s.event_id = $1
       ORDER BY s.section, s.row_label, s.seat_number`,
      [id],
    );
    if (rows.length === 0) throw BookingErrors.eventNotFound();
    res.json({ eventId: id, seats: rows });
  });

  return router;
}
