// scripts/migrate.js
//
// CLI entry point for running migrations against a finance.db. Used
// by the Dockerfile's CMD before starting the server, and runnable
// directly with `node scripts/migrate.js` for manual one-shots.
//
// All real migration logic lives in lib/migrate.js (which is also
// called at server boot). This script is a thin wrapper that:
//   1. Opens the DB
//   2. Calls runMigrations(db)
//   3. Optionally runs schema.sql for a TRULY fresh DB
//   4. Optionally runs the seed script
//
// Backwards compat: still supports the old CLI shape (just a DB
// path argument; defaults to DB_PATH env or ./data/finance.db).

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';

import { runMigrations } from '../lib/migrate.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DB_PATH = process.env.DB_PATH || join(ROOT, 'data', 'finance.db');
const SCHEMA = join(ROOT, 'db', 'schema.sql');
const OWNER = process.env.OWNER_USERNAME || 'ruben';

mkdirSync(dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('foreign_keys = ON');

console.log('Migrating', DB_PATH);

// 1. Run any pending migrations (adds user_id, rebuilds FKs, etc.).
//    This runs FIRST so the existing tables get rebuilt to v3 shape
//    before schema.sql tries to add v3-only columns/indexes against
//    an old table. The migration is idempotent — a no-op on the
//    latest version.
try {
  await runMigrations(db, OWNER);
  console.log('  + migrations applied');
} catch (e) {
  console.error('Migration failed:', e.message);
  process.exit(1);
}

// 2. Apply schema.sql (idempotent — all CREATE IF NOT EXISTS). This
//    creates any tables/indexes that don't exist yet, on a
//    freshly-migrated or fresh DB. Column/index additions go through
//    the migration step, not schema.sql, so this is mostly a safety
//    net for future table additions.
try {
  const sql = readFileSync(SCHEMA, 'utf8');
  db.exec(sql);
  console.log('  + schema.sql applied');
} catch (e) {
  console.error('Failed to apply schema.sql:', e.message);
  process.exit(1);
}

// 3. Forward-only column adds that the v1 schema missed. Kept here
//    (not in lib/migrate.js) because they're tiny and unlikely to
//    ever need to be re-run.
const has = (col, tbl) =>
  !!db.prepare(`SELECT 1 FROM pragma_table_info(?) WHERE name = ?`).get(tbl, col);
if (!has('starting_balance_cents', 'sources')) {
  db.exec(`ALTER TABLE sources ADD COLUMN starting_balance_cents INTEGER NOT NULL DEFAULT 0`);
  console.log('  + sources.starting_balance_cents');
}

db.close();
console.log(`✓ Migrations complete: ${DB_PATH}`);
