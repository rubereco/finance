// lib/migrate.js
//
// Runtime-safe migrations. Called automatically at server startup so a
// `docker compose restart` (or a fresh checkout) always self-heals to
// the current schema. The migration step is a no-op on databases that
// are already at the latest version.
//
// What "latest" means is currently defined by the multi-user migration
// (user_id columns on transactions/merchants/rules/categories/sources/
// import_log, per-user UNIQUE constraints, per-user indexes). Add new
// steps to `migrations[]` in version order; each migration function
// must be idempotent so re-running is safe.

import bcrypt from 'bcrypt';
import crypto from 'node:crypto';

// Migration: add user_id + per-user constraints (originally lived in
// scripts/migrate-multi-user.js, now also callable at server boot).
async function migrateMultiUser(db, ownerId) {
  // 0. Clean up orphaned `_X_old` tables left by a previous migration
  //    that crashed mid-rebuild. If we see one, the rebuild is broken
  //    — restore the old table, drop the half-built new one, and let
  //    the rebuildUnique step below re-run cleanly.
  for (const t of ['categories', 'merchants', 'sources', 'transactions', 'rule_sets', 'users']) {
    const hasNew = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(t);
    const hasOld = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(`_${t}_old`);
    if (hasOld && hasNew) {
      // Both exist — we crashed mid-rebuild. The OLD one has the data;
      // the NEW one might be empty or partial. Drop NEW, restore OLD.
      db.exec(`DROP TABLE ${t}`);
      db.exec(`ALTER TABLE _${t}_old RENAME TO ${t}`);
    } else if (hasOld && !hasNew) {
      // Old table survived but the new name is gone — just rename back.
      db.exec(`ALTER TABLE _${t}_old RENAME TO ${t}`);
    }
  }

  // 1. Add user_id column to each per-user table.
  function addUserIdColumn(table) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (cols.find(c => c.name === 'user_id')) return false;
    db.exec(`ALTER TABLE ${table} ADD COLUMN user_id INTEGER NOT NULL DEFAULT ${ownerId}`);
    return true;
  }
  const TABLES = ['categories', 'merchants', 'rules', 'sources', 'transactions', 'import_log'];
  for (const t of TABLES) addUserIdColumn(t);

  // 2. Replace global UNIQUE constraints with per-user ones. Skip if
  //    the new index already exists (idempotent marker).
  function rebuildUnique(table, newSchema, marker) {
    if (db.prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name=?`).get(marker)) {
      return false;
    }
    const tempName = `_${table}_old`;
    db.exec(`ALTER TABLE ${table} RENAME TO ${tempName}`);
    db.exec(newSchema);
    // Only copy columns that the OLD table actually has. This is
    // robust when the new schema adds columns the old one didn't
    // have (e.g. `active_rule_set_id` on users) — the new column
    // gets its default value.
    const oldCols = new Set(db.prepare(`PRAGMA table_info(${tempName})`).all().map(c => c.name));
    const newCols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    const colsToCopy = newCols.filter(c => oldCols.has(c));
    const colList = colsToCopy.map(c => `"${c}"`).join(', ');
    db.exec(`INSERT INTO ${table} (${colList}) SELECT ${colList} FROM ${tempName}`);
    db.exec(`DROP TABLE ${tempName}`);
    return true;
  }

  // Suppress FK checks while we rebuild tables (the rebuild preserves
  // rowids, so FK references survive, but SQLite still complains during
  // the swap).
  const fkWas = db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');

  try {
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

    // Add active_rule_set_id to users. Users need to know which rule
    // set is their "live" one for categorisation. The column is
    // nullable so existing users can be backfilled in step 5.
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('users') WHERE name='active_rule_set_id'`).get()) {
      const temp = '_users_old';
      db.exec(`ALTER TABLE users RENAME TO ${temp}`);
      db.exec(`
        CREATE TABLE users (
          id                  INTEGER PRIMARY KEY AUTOINCREMENT,
          username            TEXT    NOT NULL UNIQUE,
          password_hash       TEXT    NOT NULL,
          active_rule_set_id  INTEGER REFERENCES rule_sets(id) ON DELETE SET NULL,
          created_at          TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      // Only copy columns the old table has — `active_rule_set_id`
      // is new and gets its default (NULL).
      const oldCols = new Set(db.prepare(`PRAGMA table_info(${temp})`).all().map(c => c.name));
      const newCols = db.prepare(`PRAGMA table_info(users)`).all().map(c => c.name);
      const colsToCopy = newCols.filter(c => oldCols.has(c));
      const colList = colsToCopy.map(c => `"${c}"`).join(', ');
      db.exec(`INSERT INTO users (${colList}) SELECT ${colList} FROM ${temp}`);
      db.exec(`DROP TABLE ${temp}`);
    }

    // transactions has no UNIQUE constraint of its own, but the v1
    // schema was created with FK references to `_sources_old`,
    // `_merchants_old`, `_categories_old` (leftover names from an
    // earlier in-place rebuild). Those refs make any INSERT into
    // transactions fail with "no such table: main._X_old". Rebuild
    // it to point at the real current table names. The `idx_tx_*`
    // indexes are also re-created to match the original schema.
    const txRebuilt = rebuildUnique('transactions', `
      CREATE TABLE transactions (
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
      )
    `, 'idx_transactions_rebuild_v2');
    if (txRebuilt) {
      // Re-create the standard indexes that were dropped with the old
      // table (rebuildUnique doesn't preserve indexes).
      for (const idx of [
        'CREATE INDEX idx_tx_dedup ON transactions(source_id, external_id)',
        'CREATE INDEX idx_tx_date  ON transactions(occurred_at)',
        'CREATE INDEX idx_tx_category ON transactions(category_id)',
        'CREATE INDEX idx_tx_merchant ON transactions(merchant_id)',
        'CREATE INDEX idx_tx_flow   ON transactions(flow)',
        'CREATE INDEX idx_tx_desc   ON transactions(description_clean)',
      ]) {
        if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name=?`).get(idx.match(/CREATE INDEX (\S+)/)[1])) {
          db.exec(idx);
        }
      }
    }

    // Rebuild `rules` to (a) fix the broken FK to `_categories_old`
    // and (b) add the new `rule_set_id` column. Pre-existing user
    // rules are stamped with `rule_set_id = NULL` here; step 5 below
    // puts each user's rules into their own "My Rules" set.
    rebuildUnique('rules', `
      CREATE TABLE rules (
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
      )
    `, 'idx_rules_rebuild_v2');

    // Same FK fix for `sessions`: the v1 schema was left with a FK
    // pointing at `_users_old` (a renamed table from an in-place
    // rebuild that didn't get cleaned up). Any INSERT into sessions
    // (e.g. on login) would fail with `no such table: main._users_old`.
    rebuildUnique('sessions', `
      CREATE TABLE sessions (
        id          TEXT    PRIMARY KEY,
        user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at  TEXT    NOT NULL,
        last_seen_at TEXT   NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `, 'idx_sessions_rebuild_v2');
  } finally {
    db.pragma(`foreign_keys = ${fkWas}`);
  }

  // Re-create indexes that rebuildUnique drops on the affected tables.
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name=?`).get('idx_rules_priority')) {
    db.exec(`CREATE INDEX idx_rules_priority ON rules(priority DESC)`);
  }
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name=?`).get('idx_rules_user_id')) {
    db.exec(`CREATE INDEX idx_rules_user_id ON rules(user_id)`);
  }

  // 3. Indexes on user_id.
  for (const t of TABLES) {
    const idxName = `idx_${t}_user_id`;
    if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name=?`).get(idxName)) {
      db.exec(`CREATE INDEX idx_${t}_user_id ON ${t}(user_id)`);
    }
  }
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name=?`).get('idx_rules_rule_set_id')) {
    db.exec(`CREATE INDEX idx_rules_rule_set_id ON rules(rule_set_id)`);
  }
}

// Migration: rule sets / profiles. Wraps existing rules in named
// containers, adds a system-default set, and gives every user their
// own "My Rules" set. Idempotent.
async function migrateRuleSets(db, ownerId) {
  // 1. Create the rule_sets table (if missing).
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='rule_sets'`).get()) {
    db.exec(`
      CREATE TABLE rule_sets (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id     INTEGER,                         -- NULL = system set
        name        TEXT    NOT NULL,
        is_system   INTEGER NOT NULL DEFAULT 0,      -- 1 = read-only
        created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    db.exec(`CREATE INDEX idx_rule_sets_user_id ON rule_sets(user_id)`);
    // A user may have multiple non-system sets, but only one "My Rules"
    // and one system set overall (enforced at the application layer).
    db.exec(`CREATE UNIQUE INDEX idx_rule_sets_system ON rule_sets(is_system) WHERE is_system = 1`);
  }

  // 2. Ensure the system default set exists.
  let systemSet = db.prepare(`SELECT id FROM rule_sets WHERE is_system = 1`).get();
  if (!systemSet) {
    const r = db.prepare(`
      INSERT INTO rule_sets (user_id, name, is_system) VALUES (NULL, 'System Default', 1)
    `).run();
    systemSet = { id: r.lastInsertRowid };
  }

  // 2b. Seed the system set with canonical rules (idempotent — skipped
  //     if it already has any rules). We use the system table for the
  //     set, so the rules are visible only via duplication.
  const sysRuleCount = db.prepare(`SELECT COUNT(*) AS c FROM rules WHERE rule_set_id = ?`).get(systemSet.id).c;
  if (sysRuleCount === 0) {
    // Import here to avoid a circular load order at module boot.
    const { DEFAULT_RULES } = await import('./bootstrap.js');
    // We pin the system rules' user_id to the OWNER — they belong to
    // the same user that owns the categories, so duplicating them
    // re-resolves set_category_id by name on the owner's copy. System
    // rules are never visible in anyone else's list because the
    // categorizer scopes by `active_rule_set_id` and the system set
    // is never active. (The schema's `user_id NOT NULL DEFAULT 1`
    // doesn't allow NULL ownership, so this is the only option
    // short of relaxing the schema. The owner is who the seed
    // script would have used anyway — keeping things consistent.)
    const insert = db.prepare(`
      INSERT INTO rules (user_id, rule_set_id, priority, match_field, match_type,
                         match_pattern, set_category_id, set_subcategory, enabled)
      VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 1)
    `);
    for (const r of DEFAULT_RULES) {
      insert.run(ownerId, systemSet.id, r.priority, r.match_field, r.match_type, r.match_pattern);
    }
  }

  // 3. For every user, ensure a "My Rules" set exists, and backfill
  //    any rules that still have `rule_set_id = NULL` (from before
  //    this migration) into that set. Also wire up `active_rule_set_id`
  //    to point at "My Rules" by default.
  const users = db.prepare(`SELECT id FROM users`).all();
  const findOrCreateMyRules = db.prepare(`
    SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules' AND is_system = 0
  `);
  const insertMyRules = db.prepare(`
    INSERT INTO rule_sets (user_id, name, is_system) VALUES (?, 'My Rules', 0)
  `);
  const stampUserRules = db.prepare(`
    UPDATE rules SET rule_set_id = ? WHERE user_id = ? AND rule_set_id IS NULL
  `);
  const setActive = db.prepare(`
    UPDATE users SET active_rule_set_id = ? WHERE id = ? AND active_rule_set_id IS NULL
  `);

  for (const u of users) {
    let myRules = findOrCreateMyRules.get(u.id);
    if (!myRules) {
      const r = insertMyRules.run(u.id);
      myRules = { id: r.lastInsertRowid };
    }
    stampUserRules.run(myRules.id, u.id);
    setActive.run(myRules.id, u.id);
  }
}

// Migration: add `imported_from_sys_id` to rules and backfill it.
// This is the provenance link that powers the user-driven merge flow
// (`diffSystemRulesForUser` / `applySystemRuleMerge` in rule_sets.js).
// After this migration:
//   - Every rule in the system set has its own id (unchanged).
//   - Every user rule whose content matches a system rule is stamped
//     with that system rule's id in `imported_from_sys_id`.
//   - Pure user-created rules stay with `imported_from_sys_id = NULL`.
//   - The categorizer is unchanged — it still reads the user's active
//     set directly. The new column is only consulted by the diff.
// Idempotent: re-running is a no-op once the column exists.
async function migrateRuleProvenance(db) {
  const cols = db.prepare(`PRAGMA table_info(rules)`).all();
  if (!cols.find(c => c.name === 'imported_from_sys_id')) {
    db.exec(`ALTER TABLE rules ADD COLUMN imported_from_sys_id INTEGER REFERENCES rules(id) ON DELETE SET NULL`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_rules_imported_from_sys_id ON rules(imported_from_sys_id)`);
  }

  const sys = db.prepare(`SELECT id FROM rule_sets WHERE is_system = 1`).get();
  if (!sys) return;

  // Build a fingerprint → system-rule-id lookup once.
  const sysByFp = new Map(
    db.prepare(`
      SELECT id, match_field, match_type, match_pattern
      FROM rules WHERE rule_set_id = ?
    `).all(sys.id).map(r => [`${r.match_field}\0${r.match_type}\0${r.match_pattern}`, r.id])
  );

  // Stamp user rules that have a matching system rule. Only touch
  // rows where imported_from_sys_id is still NULL so re-runs are
  // safe (and so a user who already explicitly cleared the link
  // via "keep_yours" on a removal isn't re-linked).
  const stamp = db.prepare(`
    UPDATE rules SET imported_from_sys_id = ? WHERE id = ? AND imported_from_sys_id IS NULL
  `);
  // Pull every user rule in one shot — small per-user sets, easy to
  // do in JS for the fingerprint match.
  const userRules = db.prepare(`
    SELECT id, match_field, match_type, match_pattern
    FROM rules
    WHERE user_id IS NOT NULL AND rule_set_id != ?
  `).all(sys.id);
  let stamped = 0;
  for (const r of userRules) {
    const fp = `${r.match_field}\0${r.match_type}\0${r.match_pattern}`;
    const sysId = sysByFp.get(fp);
    if (sysId != null) {
      const res = stamp.run(sysId, r.id);
      if (res.changes > 0) stamped++;
    }
  }
  return stamped;
}

// Migration: keep the System Default set in lockstep with the
// canonical DEFAULT_RULES list. Runs at every boot — adds new
// system rules, refreshes priority/notes on existing ones, and
// removes system rules that are no longer in DEFAULT_RULES. User
// customizations are never touched. The system set is the
// project's single source of truth.
async function migrateSystemRulesSync(db, ownerId) {
  // Import locally to avoid a circular load order at module boot.
  const { syncSystemRuleSet } = await import('./rule_sets.js');
  return syncSystemRuleSet(db, ownerId);
}

// Migration: ensure every user has the default categories, sources,
// and a "My Rules" set with system rules. Older versions of the
// registration path could leave a user in a half-bootstrapped state
// (a row in `users` and a `rule_sets` row, but no categories or
// sources) — that breaks every dropdown on the /rules and
// /transactions pages. This step is a defensive backfill: for any
// user missing the baseline, run the same inserts as
// `bootstrapNewUser` in lib/bootstrap.js. Idempotent — checks
// "does this user have categories?" before touching anything.
async function migrateUserLocale(db) {
  // Idempotent: check pragma_table_info first. We use a plain ALTER
  // (not a table rebuild) because we only want to add a nullable
  // column with a default — the user_backfill migration is the last
  // heavy rebuild, so adding a new column afterwards is safe and
  // doesn't need to re-copy any data.
  const has = db.prepare(`SELECT 1 FROM pragma_table_info('users') WHERE name='locale'`).get();
  if (has) return;
  db.exec(`ALTER TABLE users ADD COLUMN locale TEXT NOT NULL DEFAULT 'en'`);
}

// user missing the baseline, run the same inserts as
// `bootstrapNewUser` in lib/bootstrap.js. Idempotent — checks
// "does this user have categories?" before touching anything.
async function migrateUserBackfill(db) {
  const { bootstrapNewUser } = await import('./bootstrap.js');
  const users = db.prepare(`SELECT id, username FROM users`).all();
  let fixed = 0;
  for (const u of users) {
    const hasCats = db.prepare(
      `SELECT 1 FROM categories WHERE user_id = ? LIMIT 1`
    ).get(u.id);
    const hasSrcs = db.prepare(
      `SELECT 1 FROM sources WHERE user_id = ? LIMIT 1`
    ).get(u.id);
    if (hasCats && hasSrcs) continue;
    try {
      bootstrapNewUser(db, u.id);
      fixed++;
    } catch (e) {
      console.warn(`[migrate] backfill failed for user ${u.username} (id=${u.id}): ${e.message}`);
    }
  }
  return fixed;
}

const migrations = [
  {
    // We can't perfectly gate this on a version stamp (no PRAGMA user_version
    // call site in v1), so the migration is its own idempotency check: it
    // returns false from every step on a v2+ DB, which we'll use to know
    // the DB is already up-to-date.
    name: 'multi-user',
    run: migrateMultiUser,
  },
  {
    name: 'rule-sets',
    run: migrateRuleSets,
  },
  {
    // Add `imported_from_sys_id` to `rules` and backfill it for any
    // user rule whose content matches a system rule. Powers the
    // user-driven merge flow (diff/apply in rule_sets.js). Idempotent.
    name: 'rule-provenance',
    run: migrateRuleProvenance,
  },
  {
    // Sync the System Default set with DEFAULT_RULES. Adds new
    // rules, refreshes priority/notes on existing ones, removes
    // rules that are no longer canonical. Idempotent — runs every
    // boot and is a no-op when DEFAULT_RULES matches the DB.
    name: 'system-rules-sync',
    run: migrateSystemRulesSync,
  },
  {
    // Defensive backfill: any user missing the default categories,
    // sources, or "My Rules" set gets the full bootstrap. Older
    // registration code paths could leave a user in a half-state
    // (a user row but no per-user data), which breaks every
    // category dropdown in the app. Idempotent — only touches
    // users missing the baseline.
    name: 'user-backfill',
    run: migrateUserBackfill,
  },
  {
    // Add `users.locale` (TEXT, default 'en') to persist each user's
    // language choice across devices. The cookie still wins for
    // anonymous users (login/register pages); once a user logs in,
    // the DB column drives the locale. Idempotent — no-op if the
    // column already exists.
    name: 'user-locale',
    run: migrateUserLocale,
  },
];

/**
 * Run any pending migrations against `db`. Safe to call at every
 * server boot — it's a no-op on a current DB.
 */
export async function runMigrations(db, ownerUsername = 'ruben') {
  // Resolve owner. If the named user doesn't exist, create them with
  // a random password (the operator can set a real one later).
  let owner = db.prepare('SELECT id FROM users WHERE username = ?').get(ownerUsername);
  if (!owner) {
    const hash = await bcrypt.hash(crypto.randomBytes(24).toString('base64url'), 12);
    const r = db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run(ownerUsername, hash);
    owner = { id: r.lastInsertRowid };
    console.warn(`[migrate] Created owner user "${ownerUsername}" (id=${owner.id}) with a random password.`);
  }

  for (const m of migrations) {
    try {
      await m.run(db, owner.id);
    } catch (e) {
      console.error(`[migrate] ${m.name} failed:`, e.message);
      throw e;
    }
  }

  // Note: the old `topUpAllUsersWithDefaults` boot-time top-up was
  // retired. New users still get the full default pack at
  // registration (via `seedMyRulesFromSystem` in bootstrap.js).
  // For existing users, the `rule-provenance` migration backfills
  // `imported_from_sys_id` on their imported rules, and any
  // system-side changes show up on the /rule-sets/:id/merge page
  // for them to review at their own pace.
}
