CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  phone TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT DEFAULT 'CUSTOMER',
  active INTEGER DEFAULT 1,
  avatar TEXT DEFAULT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  csrf_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS tours (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  region TEXT NOT NULL,
  duration TEXT NOT NULL,
  price INTEGER NOT NULL,
  original_price INTEGER NOT NULL,
  image TEXT NOT NULL,
  departure TEXT NOT NULL,
  transport TEXT NOT NULL,
  flash_sale INTEGER DEFAULT 0,
  description TEXT DEFAULT '',
  itinerary_json TEXT DEFAULT '[]',
  badge TEXT DEFAULT '',
  inclusions_json TEXT DEFAULT '[]',
  exclusions_json TEXT DEFAULT '[]',
  terms_json TEXT DEFAULT '[]',
  active INTEGER DEFAULT 1,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS tour_cost_items (
  id TEXT PRIMARY KEY,
  tour_id TEXT NOT NULL,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  notes TEXT DEFAULT '',
  amount_per_person INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS itinerary_items (
  id TEXT PRIMARY KEY,
  tour_id TEXT NOT NULL,
  day_number INTEGER NOT NULL,
  sequence INTEGER NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  location TEXT DEFAULT '',
  start_time TEXT
);

CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  tour_id TEXT NOT NULL,
  departure_at TEXT NOT NULL,
  total_seats INTEGER NOT NULL,
  reserved_seats INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  reference TEXT UNIQUE NOT NULL,
  user_id TEXT,
  schedule_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  payload_fingerprint TEXT NOT NULL,
  tour_title TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT,
  customer_email TEXT,
  note TEXT DEFAULT '',
  adults INTEGER NOT NULL,
  children INTEGER DEFAULT 0,
  infants INTEGER DEFAULT 0,
  seats_held INTEGER NOT NULL,
  unit_price INTEGER NOT NULL,
  subtotal_price INTEGER DEFAULT 0,
  discount_amount INTEGER DEFAULT 0,
  voucher_code TEXT DEFAULT NULL,
  voucher_name TEXT DEFAULT NULL,
  total_price INTEGER NOT NULL,
  status TEXT DEFAULT 'PENDING_PAYMENT',
  payment_evidence TEXT,
  payment_confirmed_at TEXT,
  cancellation_reason TEXT,
  seats_released INTEGER DEFAULT 0,
  refund_bank_bin TEXT,
  refund_bank_name TEXT,
  refund_account_number TEXT,
  refund_account_name TEXT,
  refund_reference TEXT,
  refund_transaction_id TEXT,
  refund_completed_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS payment_transactions (
  transaction_id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL,
  transfer_type TEXT NOT NULL,
  amount INTEGER NOT NULL,
  gateway TEXT DEFAULT '',
  content TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vouchers (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  discount_type TEXT NOT NULL,
  discount_value INTEGER NOT NULL,
  max_discount INTEGER DEFAULT NULL,
  min_order_value INTEGER DEFAULT 0,
  scope_type TEXT DEFAULT 'all',
  scope_regions_json TEXT DEFAULT '[]',
  scope_tour_ids_json TEXT DEFAULT '[]',
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  usage_limit INTEGER DEFAULT 0,
  used_count INTEGER DEFAULT 0,
  per_user_limit INTEGER DEFAULT 1,
  target_audience TEXT DEFAULT 'all',
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS voucher_redemptions (
  id TEXT PRIMARY KEY,
  voucher_id TEXT NOT NULL,
  voucher_code TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  user_id TEXT,
  customer_email TEXT DEFAULT '',
  customer_phone TEXT DEFAULT '',
  discount_amount INTEGER DEFAULT 0,
  status TEXT DEFAULT 'ACTIVE',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS favorites (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  tour_id TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  details TEXT DEFAULT '{}',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  slug TEXT NOT NULL,
  summary TEXT DEFAULT '',
  content TEXT DEFAULT '',
  image TEXT DEFAULT '',
  author_id INTEGER DEFAULT 1,
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tour_id TEXT NOT NULL,
  booking_id TEXT,
  user_id TEXT,
  author_name TEXT DEFAULT 'Khách hàng',
  rating INTEGER DEFAULT 5,
  content TEXT DEFAULT '',
  image TEXT DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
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
