-- db/schema.sql
-- v3: per-user data with rule-set profiles.
-- All money is stored as INTEGER minor units (cents).
-- Timestamps are ISO 8601 (UTC).

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- ============================
-- Users (auth)
-- ============================
CREATE TABLE IF NOT EXISTS users (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  username            TEXT    NOT NULL UNIQUE,
  password_hash       TEXT    NOT NULL,
  active_rule_set_id  INTEGER REFERENCES rule_sets(id) ON DELETE SET NULL,
  created_at          TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT    PRIMARY KEY,        -- opaque random token
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at  TEXT    NOT NULL,
  last_seen_at TEXT   NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- ============================
-- Sources: where transactions come from
-- ============================
CREATE TABLE IF NOT EXISTS sources (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL DEFAULT 1,
  name        TEXT    NOT NULL,           -- 'Trade Republic', 'Imagin', 'Manual'
  type        TEXT    NOT NULL,           -- 'broker', 'bank', 'card', 'manual'
  parser      TEXT,                       -- module name in lib/parsers/
  starting_balance_cents INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, name)
);
CREATE INDEX IF NOT EXISTS idx_sources_user_id ON sources(user_id);

-- ============================
-- Categories: hierarchy (parent_id) for subcategories
-- type = 'income' or 'expense'
-- ============================
CREATE TABLE IF NOT EXISTS categories (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL DEFAULT 1,
  name        TEXT    NOT NULL,
  type        TEXT    NOT NULL CHECK (type IN ('income', 'expense')),
  parent_id   INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  color       TEXT,
  icon        TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, name, parent_id)
);
CREATE INDEX IF NOT EXISTS idx_categories_user_id ON categories(user_id);
CREATE INDEX IF NOT EXISTS idx_categories_type     ON categories(type);

-- ============================
-- Merchants: canonical name → category
-- ============================
CREATE TABLE IF NOT EXISTS merchants (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL DEFAULT 1,
  name        TEXT    NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  subcategory TEXT,
  notes       TEXT,
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, name)
);
CREATE INDEX IF NOT EXISTS idx_merchants_user_id ON merchants(user_id);
CREATE INDEX IF NOT EXISTS idx_merchants_category ON merchants(category_id);

-- ============================
-- Rule Sets: named, reusable groups of rules
-- ============================
-- A rule_set is either "system" (user_id IS NULL, is_system = 1) or
-- belongs to a single user. The system set is the canonical default;
-- it's read-only. Users start with their own "My Rules" set, which
-- is pre-populated from the system set but freely editable.
CREATE TABLE IF NOT EXISTS rule_sets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER,                         -- NULL = system set
  name        TEXT    NOT NULL,
  is_system   INTEGER NOT NULL DEFAULT 0,      -- 1 = read-only
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_rule_sets_user_id ON rule_sets(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rule_sets_system ON rule_sets(is_system) WHERE is_system = 1;

-- ============================
-- Rules: pattern → category, scoped to a rule_set
-- ============================
CREATE TABLE IF NOT EXISTS rules (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL DEFAULT 1,
  rule_set_id     INTEGER REFERENCES rule_sets(id) ON DELETE CASCADE,
  priority        INTEGER NOT NULL DEFAULT 100,
  match_field     TEXT    NOT NULL DEFAULT 'description',
  match_type      TEXT    NOT NULL,
  match_pattern   TEXT    NOT NULL,
  set_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  set_subcategory TEXT,
  notes           TEXT,
  enabled         INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_rules_priority     ON rules(priority DESC);
CREATE INDEX IF NOT EXISTS idx_rules_user_id      ON rules(user_id);
CREATE INDEX IF NOT EXISTS idx_rules_rule_set_id  ON rules(rule_set_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rules_unique
  ON rules(user_id, rule_set_id, match_field, match_type, match_pattern, set_category_id, IFNULL(set_subcategory, ''));

-- ============================
-- Transactions: the actual data
-- ============================
CREATE TABLE IF NOT EXISTS transactions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL DEFAULT 1,
  source_id       INTEGER NOT NULL REFERENCES sources(id) ON DELETE RESTRICT,
  external_id     TEXT,
  occurred_at     TEXT    NOT NULL,
  amount_cents    INTEGER NOT NULL,
  currency        TEXT    NOT NULL DEFAULT 'EUR',
  flow            TEXT    NOT NULL CHECK (flow IN ('in', 'out')),
  kind            TEXT,
  description_raw TEXT    NOT NULL,
  description_clean TEXT,
  merchant_id     INTEGER REFERENCES merchants(id) ON DELETE SET NULL,
  category_id     INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  subcategory     TEXT,
  account         TEXT,
  note            TEXT,
  created_at      TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_transactions_user_id ON transactions(user_id);

-- Idempotent imports per user
CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_dedup
  ON transactions(user_id, source_id, external_id)
  WHERE external_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_dedup_fallback
  ON transactions(user_id, source_id, occurred_at, amount_cents, description_clean)
  WHERE external_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_tx_date        ON transactions(occurred_at);
CREATE INDEX IF NOT EXISTS idx_tx_category    ON transactions(category_id);
CREATE INDEX IF NOT EXISTS idx_tx_merchant    ON transactions(merchant_id);
CREATE INDEX IF NOT EXISTS idx_tx_flow        ON transactions(flow);
CREATE INDEX IF NOT EXISTS idx_tx_desc        ON transactions(description_clean);

-- ============================
-- Import log
-- ============================
CREATE TABLE IF NOT EXISTS import_log (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL DEFAULT 1,
  at              TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  source          TEXT    NOT NULL,
  inserted        INTEGER NOT NULL DEFAULT 0,
  skipped         INTEGER NOT NULL DEFAULT 0,
  uncategorized   INTEGER NOT NULL DEFAULT 0,
  dry_run         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_import_log_user_id ON import_log(user_id);
