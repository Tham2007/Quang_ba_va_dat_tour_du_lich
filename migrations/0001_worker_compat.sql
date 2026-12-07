ALTER TABLE bookings ADD COLUMN seats_released INTEGER NOT NULL DEFAULT 0;

UPDATE bookings
SET seats_released = 1
WHERE status IN ('CANCELLED', 'REFUND_PENDING', 'REFUNDED', 'COMPLETED');

CREATE TABLE IF NOT EXISTS payment_transactions (
  transaction_id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL,
  transfer_type TEXT NOT NULL,
  amount INTEGER NOT NULL,
  gateway TEXT DEFAULT '',
  content TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_user_idempotency
  ON bookings(user_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_bookings_expiry
  ON bookings(status, expires_at, seats_released);
CREATE INDEX IF NOT EXISTS idx_schedules_tour_departure
  ON schedules(tour_id, active, departure_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user_expiry
  ON sessions(user_id, expires_at);
