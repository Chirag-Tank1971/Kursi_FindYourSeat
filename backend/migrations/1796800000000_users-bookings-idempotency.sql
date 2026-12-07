-- Up Migration

-- Phase 2: users (dev login), bookings with their seats, idempotency keys.

CREATE TABLE users (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Dev login identifies users by name only (see DECISIONS.md D11).
  name       text NOT NULL UNIQUE CHECK (name ~ '^[A-Za-z0-9_.-]{2,40}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE bookings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users (id),
  event_id      uuid NOT NULL REFERENCES events (id),
  -- Only src/modules/bookings/state-machine.ts may change this column.
  status        text NOT NULL CHECK (status IN
                  ('HELD', 'PAYMENT_PENDING', 'CONFIRMED', 'EXPIRED', 'CANCELLED', 'REFUNDED')),
  amount_paise  int  NOT NULL CHECK (amount_paise > 0),
  currency      char(3) NOT NULL DEFAULT 'INR',
  -- Compared with the DATABASE clock (now()), never an app server clock.
  expires_at    timestamptz NOT NULL,
  hold_extended boolean NOT NULL DEFAULT false,
  -- Which approach created the hold (A1 / A2 / B), for benchmarks.
  hold_strategy text NOT NULL,
  version       int NOT NULL DEFAULT 0,   -- bumped on every status change
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Fairness: one in-progress booking per user per event (no hoarding by
-- opening many holds). Finished bookings (CONFIRMED etc.) don't count.
CREATE UNIQUE INDEX bookings_one_active_per_user_event
  ON bookings (user_id, event_id)
  WHERE status IN ('HELD', 'PAYMENT_PENDING');

-- Lets the expiry sweeper (Phase 3) find overdue holds without a full scan.
CREATE INDEX bookings_expiring ON bookings (expires_at)
  WHERE status IN ('HELD', 'PAYMENT_PENDING');

CREATE INDEX bookings_user ON bookings (user_id, created_at DESC);

CREATE TABLE booking_seats (
  booking_id uuid NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
  seat_id    uuid NOT NULL,
  event_id   uuid NOT NULL,
  -- 'active' while the booking holds or owns the seat; 'released' afterwards.
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released')),
  PRIMARY KEY (booking_id, seat_id),
  -- Composite FK: event_id here can never disagree with the seat's real event,
  -- so the unique index below cannot be dodged with a wrong event_id.
  FOREIGN KEY (seat_id, event_id) REFERENCES seats (id, event_id)
);

-- =====================================================================
-- GUARANTEE 1, enforced by the database itself:
-- at most ONE active row per seat. Whatever the application does (bugs,
-- races, two servers, Redis lost), a second active hold on the same seat
-- fails with unique_violation (23505). Released rows are not in the
-- index, so a seat can be booked again after a hold expires.
-- =====================================================================
CREATE UNIQUE INDEX booking_seats_one_active
  ON booking_seats (event_id, seat_id)
  WHERE status = 'active';

-- Idempotency: a retried request with the same key gets the same response.
-- A row is written in the SAME transaction as the work it describes, so it
-- exists only if that work committed (see src/http/idempotency.ts).
CREATE TABLE idempotency_keys (
  user_id       uuid NOT NULL REFERENCES users (id),
  key           text NOT NULL CHECK (length(key) BETWEEN 1 AND 255),
  scope         text NOT NULL,          -- e.g. 'POST /bookings'
  request_hash  text NOT NULL,          -- same key + different body = client bug
  response_code int  NOT NULL,
  response_body jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
-- For deleting keys older than 24h (cleanup job, Phase 3).
CREATE INDEX idempotency_keys_created ON idempotency_keys (created_at);

-- Supabase Data API stays closed (see 1796700000000_enable-row-level-security).
ALTER TABLE users            ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookings         ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking_seats    ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;

-- Down Migration

DROP TABLE idempotency_keys;
DROP TABLE booking_seats;
DROP TABLE bookings;
DROP TABLE users;
