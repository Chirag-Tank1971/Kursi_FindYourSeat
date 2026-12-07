-- Up Migration

-- An order may have several payment attempts. Keep provider identities scoped
-- by provider so webhooks and reconciliations can be safely deduplicated.
CREATE TABLE payment_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL UNIQUE REFERENCES bookings(id),
  provider text NOT NULL CHECK (provider IN ('fake', 'razorpay')),
  provider_order_id text,
  receipt text NOT NULL,
  status text NOT NULL CHECK (status IN ('CREATING', 'CREATED', 'PAID', 'FAILED')),
  amount_paise int NOT NULL CHECK (amount_paise > 0),
  currency char(3) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_order_id),
  UNIQUE (provider, receipt),
  UNIQUE (id, provider)
);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('fake', 'razorpay')),
  provider_payment_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('CREATED', 'FAILED', 'CAPTURED', 'REFUND_PENDING', 'REFUNDED')),
  amount_paise int NOT NULL CHECK (amount_paise > 0),
  currency char(3) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_payment_id),
  FOREIGN KEY (order_id, provider) REFERENCES payment_orders(id, provider)
);

CREATE TABLE refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL UNIQUE REFERENCES payments(id),
  provider_refund_id text UNIQUE,
  status text NOT NULL CHECK (status IN ('PENDING', 'PROCESSED', 'FAILED')),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_events (
  provider text NOT NULL,
  provider_event_id text NOT NULL,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_event_id)
);

CREATE TABLE outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type text NOT NULL,
  payload jsonb NOT NULL,
  attempts int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  dead_at timestamptz
);
CREATE INDEX outbox_pending ON outbox (next_attempt_at, id)
  WHERE processed_at IS NULL AND dead_at IS NULL;
CREATE INDEX payment_orders_reconcile ON payment_orders (created_at)
  WHERE status = 'CREATED';

ALTER TABLE payment_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox ENABLE ROW LEVEL SECURITY;

-- Down Migration
DROP TABLE outbox;
DROP TABLE webhook_events;
DROP TABLE refunds;
DROP TABLE payments;
DROP TABLE payment_orders;
