-- Up Migration

-- Migrations grow phase by phase, so the history shows how the schema evolved.
-- Phase 1: the catalogue (events and their seats). Bookings arrive in Phase 2.

CREATE TABLE events (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                  text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  venue                 text NOT NULL,
  starts_at             timestamptz NOT NULL,
  sale_opens_at         timestamptz NOT NULL,
  status                text NOT NULL DEFAULT 'draft'
                        CHECK (status IN ('draft', 'on_sale', 'closed')),
  -- When true, the waiting room is on and booking needs an admission token (Phase 5).
  high_demand           boolean NOT NULL DEFAULT false,
  max_seats_per_booking int NOT NULL DEFAULT 6 CHECK (max_seats_per_booking BETWEEN 1 AND 20),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sale_opens_before_event CHECK (sale_opens_at < starts_at)
);

CREATE TABLE seats (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  section     text NOT NULL,
  row_label   text NOT NULL,            -- "row" is a reserved word in SQL
  seat_number int  NOT NULL CHECK (seat_number > 0),
  -- Money is stored as integer paise: floats cannot represent 0.10 exactly.
  price_paise int  NOT NULL CHECK (price_paise > 0),
  currency    char(3) NOT NULL DEFAULT 'INR',

  -- A physical seat exists once per event.
  CONSTRAINT seats_unique_position UNIQUE (event_id, section, row_label, seat_number),

  -- Looks redundant (id is already unique) but it lets booking_seats (Phase 2)
  -- use a composite foreign key (seat_id, event_id). That makes it impossible
  -- to store a booking_seats row whose event_id disagrees with the seat's real
  -- event, which matters because the anti-double-booking unique index is
  -- keyed on (event_id, seat_id).
  CONSTRAINT seats_id_event_unique UNIQUE (id, event_id)
);

-- Seat map query: "all seats of an event, in display order".
-- The unique constraint above already gives us an index starting with event_id.

-- Down Migration

DROP TABLE seats;
DROP TABLE events;
