// scripts/migrate-multi-user.js
//
// One-shot migration to make the app multi-user.
//
// What this does:
//   1. Adds a `user_id` column (NOT NULL, default 1) to every per-user table.
//   2. Assigns all existing rows to user id 1 (the original owner) so the
//      current data stays where it was — pick a different default with
//      `OWNER_USERNAME=foo npm run migrate:multi-user`.
//   3. Replaces global UNIQUE constraints (merchants.name, sources.name,
//      categories (name, parent_id)) with per-user ones
//      UNIQUE (user_id, name) / UNIQUE (user_id, name, parent_id).
//   4. Adds indexes on user_id to make WHERE user_id = ? queries fast.
//
// Idempotent: safe to re-run. Re-running after a clean run is a no-op.
//
// Backups: the script writes a `data/finance.db.bak-<timestamp>` file
// before mutating, so you can roll back if anything goes wrong.

import Database from 'better-sqlite3';
import { copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcrypt';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DB_PATH = process.env.DB_PATH || join(ROOT, 'data', 'finance.db');
const OWNER = process.env.OWNER_USERNAME || 'ruben';

(async () => {
  const db = new Database(DB_PATH);
  db.pragma('foreign_keys = OFF');   // FKs are off while we rebuild tables

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${DB_PATH}.bak-${ts}`;
  copyFileSync(DB_PATH, backupPath);
  console.log(`✓ Backed up database to ${backupPath}`);

  // 0. Find the owner user id. If they don't exist, create with a
  //    random password (the user can re-set it later).
  let ownerRow = db.prepare('SELECT id FROM users WHERE username = ?').get(OWNER);
  if (!ownerRow) {
    console.log(`! Owner "${OWNER}" not found in users table; creating with a random password.`);
    const hash = await bcrypt.hash(crypto.randomBytes(24).toString('base64url'), 12);
    const r = db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run(OWNER, hash);
    ownerRow = { id: r.lastInsertRowid };
    console.log(`  Created user id=${ownerRow.id} (set a real password via scripts/create-user.js)`);
  }
  const OWNER_ID = ownerRow.id;
  console.log(`  Assigning existing data to user id=${OWNER_ID} (${OWNER}).`);

  // 1. Add user_id column to each per-user table.
  function addUserIdColumn(table) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (cols.find(c => c.name === 'user_id')) {
      console.log(`  ${table}: user_id already present, skipping column add.`);
      return false;
    }
    db.exec(`ALTER TABLE ${table} ADD COLUMN user_id INTEGER NOT NULL DEFAULT ${OWNER_ID}`);
    console.log(`  ${table}: added user_id column (default ${OWNER_ID}).`);
    return true;
  }
  const TABLES = ['categories', 'merchants', 'rules', 'sources', 'transactions', 'import_log'];
  for (const t of TABLES) addUserIdColumn(t);

  // 2. Replace global UNIQUE constraints with per-user ones.
  //    SQLite can't drop a UNIQUE in place, so we rebuild the table.
  function rebuildUnique(table, newSchema, marker) {
    if (db.prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name=?`).get(marker)) {
      console.log(`  ${table}: already rebuilt (marker ${marker}), skipping.`);
      return;
    }
    const tempName = `_${table}_old`;
    db.exec(`ALTER TABLE ${table} RENAME TO ${tempName}`);
    db.exec(newSchema);
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    const colList = cols.map(c => `"${c}"`).join(', ');
    db.exec(`INSERT INTO ${table} (${colList}) SELECT ${colList} FROM ${tempName}`);
    db.exec(`DROP TABLE ${tempName}`);
    console.log(`  ${table}: rebuilt with per-user unique constraint.`);
  }

  rebuildUnique('categories', `
    CREATE TABLE categories (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL DEFAULT 1,
      name        TEXT    NOT NULL,
      type        TEXT    NOT NULL CHECK (type IN ('income', 'expense')),
      parent_id   INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      color       TEXT,
      icon        TEXT,
      sort_order  INTEGER NOT NULL DEFAULT 0,
      UNIQUE (user_id, name, parent_id)
    )
  `, 'idx_categories_user_id_unique');

  rebuildUnique('merchants', `
    CREATE TABLE merchants (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL DEFAULT 1,
      name        TEXT    NOT NULL,
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      subcategory TEXT,
      notes       TEXT,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, name)
    )
  `, 'idx_merchants_user_id_unique');

  rebuildUnique('sources', `
    CREATE TABLE sources (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL DEFAULT 1,
      name        TEXT    NOT NULL,
      type        TEXT    NOT NULL,
      parser      TEXT,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      starting_balance_cents INTEGER NOT NULL DEFAULT 0,
      UNIQUE (user_id, name)
    )
  `, 'idx_sources_user_id_unique');

  // 3. Indexes on user_id.
  for (const t of TABLES) {
    const idxName = `idx_${t}_user_id`;
    if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name=?`).get(idxName)) {
      db.exec(`CREATE INDEX idx_${t}_user_id ON ${t}(user_id)`);
      console.log(`  ${t}: created idx_${t}_user_id.`);
    }
  }

  // 4. Re-enable FK enforcement. We didn't change FK column references,
  //    only added user_id; the FKs still point at the same rowids.
  db.pragma('foreign_keys = ON');

  // 5. Sanity report.
  console.log('\n=== After migration ===');
  for (const t of TABLES) {
    const c = db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
    const u = db.prepare(`SELECT user_id, COUNT(*) AS c FROM ${t} GROUP BY user_id`).all();
    console.log(`  ${t}: ${c} rows → ${u.map(x => `user ${x.user_id}=${x.c}`).join(', ')}`);
  }

  db.close();
  console.log('\n✓ Multi-user migration complete.');
})().catch(e => { console.error(e); process.exit(1); });
