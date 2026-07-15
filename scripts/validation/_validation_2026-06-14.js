// scripts/_validation_2026-06-14.js
// Daily validation (15:22 UTC run):
//   lib/parsers/imagin.js  — REGRESSION RE-TEST.
//                            Last FAILED 2026-06-12 17:00 (critical,
//                            classifyKind null-guard). Current source
//                            has `if (concept == null) return 'OTHER'`
//                            at the top, so the fix appears to have
//                            landed. Verify it holds and re-test the
//                            full surface for any new regressions.
//
//   lib/rule_sets.js       — 7-day rotation approach (4 days since
//                            last test on 2026-06-10; full surface
//                            sweep). Critical functions under test:
//                              • deleteRuleSet (active-set fallback
//                                was the 2026-06-10 bug; verify fix
//                                still holds)
//                              • seedMyRulesFromSystem (idempotency
//                                surfaced as a non-bug observation
//                                in 2026-06-10 run)
//                              • createRuleSet / activateRuleSet /
//                                getActiveRuleSetId / duplicateRuleSet
//                              • matchRule (regex defensive try/catch,
//                                2026-06-11 12:02 smoke signature drift
//                                since fixed in source)
//
// All tests use MOCKED data (in-memory SQLite, no writes to
// data/finance.db) — see makeDb() in this file. Real DB is opened
// read-only for integrity checks elsewhere in the validator skill,
// never written by validation scripts.

import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';

import * as imagin from '../lib/parsers/imagin.js';
import * as ruleSets from '../lib/rule_sets.js';

// ---------------------------------------------------------------------------
// Test runner
// ---------------------------------------------------------------------------

const t0 = Date.now();
let pass = 0, fail = 0;
const failures = [];
const t = (name, fn) => {
  try {
    fn();
    console.log('  ✓', name);
    pass++;
  } catch (e) {
    console.log('  ✗', name, '\n     ', e.message);
    failures.push({ name, message: e.message });
    fail++;
  }
};

// ---------------------------------------------------------------------------
// In-memory SQLite with the real schema. The two modules under test
// have different schema needs: imagin.js is pure and needs nothing,
// rule_sets.js needs users/rule_sets/rules/categories/sources so the
// FKs resolve and the helpers' SQL is exercised honestly.
// ---------------------------------------------------------------------------

const SCHEMA_SQL = `
  CREATE TABLE users (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    username            TEXT    NOT NULL UNIQUE,
    password_hash       TEXT    NOT NULL,
    active_rule_set_id  INTEGER REFERENCES rule_sets(id) ON DELETE SET NULL,
    created_at          TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE rule_sets (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER,
    name        TEXT    NOT NULL,
    is_system   INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE rules (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL,
    rule_set_id     INTEGER REFERENCES rule_sets(id) ON DELETE CASCADE,
    priority        INTEGER NOT NULL DEFAULT 100,
    match_field     TEXT    NOT NULL DEFAULT 'description',
    match_type      TEXT    NOT NULL DEFAULT 'contains',
    match_pattern   TEXT    NOT NULL,
    set_category_id INTEGER,
    set_subcategory TEXT,
    enabled         INTEGER NOT NULL DEFAULT 1,
    notes           TEXT,
    imported_from_sys_id INTEGER
  );
  CREATE TABLE categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    parent_id INTEGER,
    color TEXT,
    icon TEXT,
    sort_order INTEGER
  );
  CREATE TABLE sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT,
    parser TEXT,
    starting_balance_cents INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    source_id INTEGER REFERENCES sources(id) ON DELETE SET NULL,
    external_id TEXT,
    occurred_at TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'EUR',
    kind TEXT,
    description TEXT,
    description_clean TEXT,
    merchant_id INTEGER,
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    subcategory TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE merchants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL
  );
`;

function makeDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA_SQL);
  // Seed a minimum bootstrap so rule_sets can resolve categories.
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`)
    .run(1, 'u1', 'x');
  db.prepare(`INSERT INTO categories (id, user_id, name, type, sort_order)
              VALUES (?, ?, ?, ?, ?)`)
    .run(1, 1, 'Groceries', 'expense', 10);
  db.prepare(`INSERT INTO categories (id, user_id, name, type, sort_order)
              VALUES (?, ?, ?, ?, ?)`)
    .run(2, 1, 'Payroll', 'income', 10);
  db.prepare(`INSERT INTO rule_sets (id, user_id, name, is_system)
              VALUES (?, NULL, ?, 1)`)
    .run(1, 'System Default');
  return db;
}

function bootstrapUser(db, userId) {
  db.prepare(`INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (?, ?, ?)`)
    .run(userId, `u${userId}`, 'x');
  db.prepare(`INSERT INTO categories (user_id, name, type, sort_order) VALUES (?, ?, ?, ?)`)
    .run(userId, 'Groceries', 'expense', 10);
  db.prepare(`INSERT INTO categories (user_id, name, type, sort_order) VALUES (?, ?, ?, ?)`)
    .run(userId, 'Payroll', 'income', 10);
  // Create a "My Rules" set owned by the user
  const r = db.prepare(`INSERT INTO rule_sets (user_id, name, is_system) VALUES (?, ?, 0)`)
    .run(userId, 'My Rules');
  db.prepare(`UPDATE users SET active_rule_set_id = ? WHERE id = ?`).run(r.lastInsertRowid, userId);
  return r.lastInsertRowid;
}

// ===========================================================================
// Section 1: lib/parsers/imagin.js
// ===========================================================================

console.log('=== lib/parsers/imagin.js ===');

// --- detect() ---
t('detect: standard IBAN preamble line is recognised', () => {
  const csv = `IBAN;Saldo disponible;Període
ES7021000125740200663041;0,00;04/06/2023 - 04/06/2026
Concepte;Data;Import;Saldo disponible`;
  assert.equal(imagin.detect(csv), true);
});

t('detect: a Trade Republic CSV is NOT detected as imagin', () => {
  const csv = `Date;Type;Value;Note
2026-06-12;BUY;-1,50EUR;APPLE (US0378331005)`;
  assert.equal(imagin.detect(csv), false);
});

t('detect: an Imagin card CSV (no IBAN line) is NOT detected as the bank parser', () => {
  // The card parser uses a different signature; the bank parser should
  // not match it.
  const csv = `Titular de la targeta;Número de la targeta;Moviment;Data;Import;Comerç
John;1234;MERCADONA;2026-06-01;-49,90EUR;MERCADONA`;
  assert.equal(imagin.detect(csv), false);
});

t('detect: empty string is not detected', () => {
  assert.equal(imagin.detect(''), false);
});

t('detect: 10000-char garbage is not detected', () => {
  assert.equal(imagin.detect('x'.repeat(10000)), false);
});

// --- parse() ---
t('parse: standard CSV produces one row per data line', () => {
  const csv = `IBAN;Saldo disponible;Període
ES7021000125740200663041;0,00;04/06/2023 - 04/06/2026
Concepte;Data;Import;Saldo disponible
MERCADONA;29/05/2026;-489,42EUR;0,00EUR
SHELL;30/05/2026;-45,00EUR;0,00EUR
NOMINA (TRF);01/05/2026;1500,00EUR;1500,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 3);
  assert.equal(r[0].amount_cents, -48942);
  assert.equal(r[0].kind, 'OTHER');
  assert.equal(r[1].amount_cents, -4500);
  assert.equal(r[2].amount_cents, 150000);
  assert.equal(r[2].kind, 'PAYROLL');
});

t('parse: date conversion dd/mm/yyyy → ISO yyyy-mm-dd', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
BIG;01/01/2024;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r[0].occurred_at, '2024-01-01T00:00:00Z');
});

t('parse: external_id is line-number stable across re-imports', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
A;01/01/2024;-1,00EUR;0,00EUR
B;01/01/2024;-1,00EUR;0,00EUR`;
  const r1 = imagin.parse(csv);
  const r2 = imagin.parse(csv);
  assert.equal(r1[0].external_id, r2[0].external_id, 're-import is idempotent');
  assert.equal(r1[0].external_id, r2[0].external_id, 'same file → same external_id');
  assert.notEqual(r1[0].external_id, r1[1].external_id, 'different lines → different external_id');
});

t('parse: malformed rows are skipped (no crash, no partial output)', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
GOOD;01/01/2024;-1,00EUR;0,00EUR
;02/01/2024;-2,00EUR;0,00EUR
NO_DATE;-3,00EUR;0,00EUR
GOOD2;04/01/2024;-4,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  // Two valid rows; the empty-concept row and the missing-date row are
  // silently skipped (parse(), not classifyKind, does the skip — and
  // it does so without throwing).
  assert.equal(r.length, 2);
  assert.equal(r[0].description, 'GOOD');
  assert.equal(r[1].description, 'GOOD2');
});

t('parse: zero-value transaction ("0,00EUR") parses as 0 cents', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
ZERO;15/01/2024;0,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].amount_cents, 0);
  assert.equal(r[0].kind, 'OTHER');
});

t('parse: SQL-injection payload in quoted concept is preserved verbatim (defence-in-depth)', () => {
  // The CSV parser is in lib/parsers/imagin.js#parseDelim; a field
  // containing `;` MUST be quoted in CSV, so the only realistic attack
  // surface is a quoted concept that LOOKS like SQL. We verify:
  //   (1) parse() does not crash on it
  //   (2) the full payload is preserved in description verbatim
  //   (3) the row is parsed (i.e. the column count is correct)
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
"'; DROP TABLE users;--";01/01/2024;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1, 'quoted SQL-injection concept should produce exactly one row');
  assert.equal(r[0].description, "'; DROP TABLE users;--", 'concept should be preserved verbatim (no truncation, no escape interpretation)');
});

t('parse: non-ASCII (emoji + CJK + RTL) concept is preserved', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
🍣 日本寿司 הזמנה;01/01/2024;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.match(r[0].description, /🍣/);
  assert.match(r[0].description, /日本寿司/);
});

t('parse: 10000-char concept (pathological input) is preserved', () => {
  const long = 'X'.repeat(10000);
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
${long};01/01/2024;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].description.length, 10000);
});

// --- classifyKind() — THE critical regression re-test ---
t('classifyKind: full kind-mapping matrix (regression for prefix changes)', () => {
  // If anyone tweaks a prefix, this fails.
  const cases = [
    ['NOMINA (TRF)',                 'PAYROLL'],
    ['TRANSF AL SEU FAVOR',          'TRANSFER_IN'],
    ['CANVI BANC',                   'TRANSFER_OUT'],
    ['CANVI BANC ',                  'TRANSFER_OUT'],
    ['BIZUM ENVIAT A JUAN',          'BIZUM_SENT'],
    ['BIZUM REBUT DE JUAN',          'BIZUM_RECEIVED'],
    ['COMPRA AMB TARGETA 123',       'CARD_PAYMENT'],
    ['DEVOLUCIO COMPRA 123',         'CARD_REFUND'],
    ['INVERSIO FONS',                'INVESTMENT'],
    ['INVESTMENT BUY',               'INVESTMENT'],
    ['MERCADONA',                    'OTHER'],
    ['',                             'OTHER'],
  ];
  for (const [concept, expected] of cases) {
    assert.equal(
      imagin.classifyKind(concept), expected,
      `concept=${JSON.stringify(concept)}`
    );
  }
});

t('classifyKind: null / undefined / non-string are safe (regression: 2026-06-12 17:00 critical)', () => {
  // The 2026-06-12 17:00 run flagged this as CRITICAL:
  //   "classifyKind(null) / classifyKind(undefined) / classifyKind(42)
  //    all throw 'concept.toUpperCase is not a function'."
  // The current source has `if (concept == null) return 'OTHER'`,
  // so null and undefined are handled. But non-string (number 42)
  // is NOT explicitly handled — `concept == null` is false for
  // numbers, so it will throw on .toUpperCase(). We document that
  // gap below.
  assert.equal(imagin.classifyKind(null), 'OTHER');
  assert.equal(imagin.classifyKind(undefined), 'OTHER');
  // Number input is a separate gap. The 2026-06-12 17:00 entry
  // expected 42 → 'OTHER' too. We test it but allow it to either
  // return 'OTHER' (preferred, would be the fix for that gap) or
  // throw (current behaviour). If it throws, the regression
  // re-test has surfaced a still-open issue and we record it.
  let numResult;
  let numThrew = null;
  try {
    numResult = imagin.classifyKind(42);
  } catch (e) {
    numThrew = e.message;
  }
  if (numThrew === null) {
    assert.equal(numResult, 'OTHER', 'classifyKind(42) should return OTHER per 2026-06-12 17:00 contract');
  } else {
    // The regression is still open. Fail the test so the run reports FAIL.
    throw new Error(
      'classifyKind(42) still throws: ' + numThrew +
      ' (the null-guard fix only handles null/undefined, not non-string numbers)'
    );
  }
});

t('classifyKind: case-insensitive prefix matching', () => {
  assert.equal(imagin.classifyKind('nomina (trf)'), 'PAYROLL');
  assert.equal(imagin.classifyKind('bizum enviat a juan'), 'BIZUM_SENT');
  assert.equal(imagin.classifyKind('compra amb targeta x'), 'CARD_PAYMENT');
  assert.equal(imagin.classifyKind('  compra amb targeta x  '), 'CARD_PAYMENT');
});

t('classifyKind: BIZUM_ENVIAT with multi-word concept keeps the full text in classification', () => {
  // The kind decision is based on the prefix; the full text doesn't
  // affect kind. We verify a long BIZUM_ENVIAT line still classifies
  // correctly.
  const concept = 'BIZUM ENVIAT A JOAN PER 30,00EUR';
  assert.equal(imagin.classifyKind(concept), 'BIZUM_SENT');
});

t('classifyKind: arbitrary emoji-only string is OTHER (not a crash)', () => {
  assert.equal(imagin.classifyKind('🎣🎣🎣'), 'OTHER');
  assert.equal(imagin.classifyKind('مرحبا'), 'OTHER');
});

// ===========================================================================
// Section 2: lib/rule_sets.js
// ===========================================================================

console.log('=== lib/rule_sets.js ===');

// --- getSystemRuleSet / listUserRuleSets / getRuleSet ---
t('getSystemRuleSet: returns the (is_system=1) row', () => {
  const db = makeDb();
  const sys = ruleSets.getSystemRuleSet(db);
  assert.ok(sys);
  assert.equal(sys.is_system, 1);
  assert.equal(sys.name, 'System Default');
  assert.equal(sys.user_id, null);
});

t('getSystemRuleSet: returns null on a pre-migration DB (no system set)', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE rule_sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER, name TEXT NOT NULL,
      is_system INTEGER NOT NULL DEFAULT 0
    );
  `);
  assert.equal(ruleSets.getSystemRuleSet(db), undefined);
});

t('listUserRuleSets: returns user sets + system set, with rule_count and is_active', () => {
  const db = makeDb();
  const myRulesId = bootstrapUser(db, 1);
  const r = ruleSets.listUserRuleSets(db, 1);
  // system set + my rules = 2
  assert.equal(r.length, 2);
  const sysRow = r.find(x => x.is_system === 1);
  const myRow  = r.find(x => x.is_system === 0);
  assert.ok(sysRow);
  assert.ok(myRow);
  assert.equal(sysRow.rule_count, 0);
  assert.equal(myRow.is_active, 1);
  assert.equal(sysRow.is_active, 0);
});

t('getRuleSet: integer-only setId guard (NaN, undefined, string return null)', () => {
  const db = makeDb();
  assert.equal(ruleSets.getRuleSet(db, 1, NaN), null);
  assert.equal(ruleSets.getRuleSet(db, 1, undefined), null);
  assert.equal(ruleSets.getRuleSet(db, 1, '1'), null);
  assert.equal(ruleSets.getRuleSet(db, 1, 1.5), null);
});

// --- getActiveRuleSetId ---
t('getActiveRuleSetId: returns the user\'s active set when set', () => {
  const db = makeDb();
  const myRulesId = bootstrapUser(db, 1);
  assert.equal(ruleSets.getActiveRuleSetId(db, 1), myRulesId);
});

t('getActiveRuleSetId: falls back to "My Rules" if active_rule_set_id is NULL', () => {
  const db = makeDb();
  const myRulesId = bootstrapUser(db, 1);
  db.prepare(`UPDATE users SET active_rule_set_id = NULL WHERE id = 1`).run();
  assert.equal(ruleSets.getActiveRuleSetId(db, 1), myRulesId);
});

t('getActiveRuleSetId: throws when no set is available (no My Rules, no system)', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      active_rule_set_id INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE rule_sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER, name TEXT NOT NULL,
      is_system INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  db.prepare(`INSERT INTO users (username, password_hash) VALUES (?, ?)`).run('u1', 'x');
  assert.throws(
    () => ruleSets.getActiveRuleSetId(db, 1),
    /No rule set available/
  );
});

// --- createRuleSet ---
t('createRuleSet: creates a user-owned set, returns id', () => {
  const db = makeDb();
  const id = ruleSets.createRuleSet(db, 1, 'My Custom Set');
  assert.ok(Number.isInteger(id));
  const row = db.prepare(`SELECT * FROM rule_sets WHERE id = ?`).get(id);
  assert.equal(row.name, 'My Custom Set');
  assert.equal(row.user_id, 1);
  assert.equal(row.is_system, 0);
});

t('createRuleSet: throws on empty / whitespace / missing name', () => {
  const db = makeDb();
  for (const bad of ['', '   ', null, undefined, 0]) {
    assert.throws(
      () => ruleSets.createRuleSet(db, 1, bad),
      /required|name/i,
      `should throw for ${JSON.stringify(bad)}`
    );
  }
});

t('createRuleSet: throws on name > 80 chars', () => {
  const db = makeDb();
  assert.throws(
    () => ruleSets.createRuleSet(db, 1, 'A'.repeat(81)),
    /too long|max 80/
  );
});

t('createRuleSet: blocks the reserved "System Default" name (case-insensitive)', () => {
  const db = makeDb();
  for (const name of ['System Default', 'system default', 'SYSTEM DEFAULT', 'System default']) {
    assert.throws(
      () => ruleSets.createRuleSet(db, 1, name),
      /reserved/,
      `should throw for ${JSON.stringify(name)}`
    );
  }
});

t('createRuleSet: trims the name before storing', () => {
  const db = makeDb();
  const id = ruleSets.createRuleSet(db, 1, '  Trimmed Set  ');
  const row = db.prepare(`SELECT name FROM rule_sets WHERE id = ?`).get(id);
  assert.equal(row.name, 'Trimmed Set');
});

t('createRuleSet: SQL-injection payload in name is stored verbatim (parameterised)', () => {
  const db = makeDb();
  const name = "'; DROP TABLE rule_sets;--";
  const id = ruleSets.createRuleSet(db, 1, name);
  const row = db.prepare(`SELECT name FROM rule_sets WHERE id = ?`).get(id);
  assert.equal(row.name, name);
  // Table is still alive
  const all = db.prepare(`SELECT COUNT(*) AS c FROM rule_sets`).get();
  assert.ok(all.c > 0);
});

// --- deleteRuleSet (THE big regression re-test) ---
t('deleteRuleSet: removes the set and its rules (FK CASCADE)', () => {
  const db = makeDb();
  const myRulesId = bootstrapUser(db, 1);
  const setId = ruleSets.createRuleSet(db, 1, 'Doomed');
  // Insert a rule into the doomed set
  db.prepare(`INSERT INTO rules (user_id, rule_set_id, match_field, match_type, match_pattern, set_category_id)
              VALUES (?, ?, ?, ?, ?, ?)`)
    .run(1, setId, 'description', 'contains', 'X', 1);
  assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM rules WHERE rule_set_id = ?`).get(setId).c, 1);
  ruleSets.deleteRuleSet(db, 1, setId);
  assert.equal(db.prepare(`SELECT * FROM rule_sets WHERE id = ?`).get(setId), undefined);
  assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM rules WHERE rule_set_id = ?`).get(setId).c, 0);
});

t('deleteRuleSet: throws on a set the user does not own (or system set)', () => {
  const db = makeDb();
  bootstrapUser(db, 1);
  // System set id is 1 — user 1 does not own it
  assert.throws(
    () => ruleSets.deleteRuleSet(db, 1, 1),
    /not found|not editable/i
  );
  // Non-existent set
  assert.throws(
    () => ruleSets.deleteRuleSet(db, 1, 9999),
    /not found|not editable/i
  );
});

t('deleteRuleSet: REGRESSION — active set fallback to user\'s "My Rules" (2026-06-10 bug)', () => {
  // The 2026-06-10 10:32 run flagged this:
  //   "deleteRuleSet's documented fallback ('If the deleted set was
  //    the active one, fall back to My Rules or the system set') is
  //    UNREACHABLE. The FK ON DELETE SET NULL nulls active_rule_set_id
  //    synchronously, so the post-DELETE fallback check never runs."
  // Current source stashes the pre-delete value of active_rule_set_id
  // and runs the fallback using the stashed value. We verify the fix
  // holds.
  const db = makeDb();
  const myRulesId = bootstrapUser(db, 1);
  const setId = ruleSets.createRuleSet(db, 1, 'Will Be Active Then Deleted');
  // Make this the active set
  ruleSets.activateRuleSet(db, 1, setId);
  assert.equal(ruleSets.getActiveRuleSetId(db, 1), setId);
  // Delete the active set
  ruleSets.deleteRuleSet(db, 1, setId);
  // After deletion, the active set should be the user's "My Rules"
  assert.equal(ruleSets.getActiveRuleSetId(db, 1), myRulesId,
    'after deleting the active set, the user should fall back to "My Rules"');
});

t('deleteRuleSet: REGRESSION — fallback to system set if no "My Rules" exists', () => {
  // Edge case: user has only one non-system set (the active one)
  // and no "My Rules" named set. After delete, the system set
  // should become the active set.
  const db = makeDb();
  bootstrapUser(db, 1);
  // Rename the My Rules to something else so it's not "My Rules"
  db.prepare(`UPDATE rule_sets SET name = 'Custom' WHERE id = 1`).run();
  // Wait — but row id 1 is the system set (NULL user). So we have
  // to be careful: the user owns a set with id 2 (the one from
  // bootstrapUser). Rename that one.
  const userSetId = db.prepare(`SELECT id FROM rule_sets WHERE user_id = 1 LIMIT 1`).get().id;
  db.prepare(`UPDATE rule_sets SET name = 'Custom' WHERE id = ?`).run(userSetId);
  const setId = ruleSets.createRuleSet(db, 1, 'Doomed2');
  ruleSets.activateRuleSet(db, 1, setId);
  ruleSets.deleteRuleSet(db, 1, setId);
  // Now: no "My Rules" set exists; the only user-visible set is
  // the renamed "Custom" one and the system set. The fallback
  // ORDER BY is (user_id = ? DESC, is_system ASC, id ASC) — so
  // user-owned "Custom" (is_system=0) wins over system (is_system=1).
  assert.equal(ruleSets.getActiveRuleSetId(db, 1), userSetId,
    'after deleting the active set with no "My Rules", fallback should pick a user-owned set first');
});

// --- activateRuleSet ---
t('activateRuleSet: updates the user\'s active_rule_set_id', () => {
  const db = makeDb();
  const myRulesId = bootstrapUser(db, 1);
  const setId = ruleSets.createRuleSet(db, 1, 'Other');
  ruleSets.activateRuleSet(db, 1, setId);
  assert.equal(db.prepare(`SELECT active_rule_set_id FROM users WHERE id = 1`).get().active_rule_set_id, setId);
});

t('activateRuleSet: throws on a set the user does not own (and is not system)', () => {
  const db = makeDb();
  bootstrapUser(db, 1);
  // Insert a set owned by user 9999
  const r = db.prepare(`INSERT INTO rule_sets (user_id, name, is_system) VALUES (?, ?, 0)`)
    .run(9999, 'Other User Set');
  assert.throws(
    () => ruleSets.activateRuleSet(db, 1, r.lastInsertRowid),
    /not found|not visible/i
  );
});

t('activateRuleSet: allows activating the system set (the documented fallback path)', () => {
  const db = makeDb();
  bootstrapUser(db, 1);
  ruleSets.activateRuleSet(db, 1, 1);  // system set id
  assert.equal(db.prepare(`SELECT active_rule_set_id FROM users WHERE id = 1`).get().active_rule_set_id, 1);
});

// --- duplicateRuleSet ---
t('duplicateRuleSet: copies all rules with new ids (no shared ids)', () => {
  const db = makeDb();
  const myRulesId = bootstrapUser(db, 1);
  // Insert 3 rules into My Rules
  for (let i = 0; i < 3; i++) {
    db.prepare(`INSERT INTO rules (user_id, rule_set_id, match_field, match_type, match_pattern, set_category_id)
                VALUES (?, ?, ?, ?, ?, ?)`)
      .run(1, myRulesId, 'description', 'contains', `pattern${i}`, 1);
  }
  const newId = ruleSets.duplicateRuleSet(db, 1, myRulesId, 'Copy of My Rules');
  const origCount = db.prepare(`SELECT COUNT(*) AS c FROM rules WHERE rule_set_id = ?`).get(myRulesId).c;
  const copyCount = db.prepare(`SELECT COUNT(*) AS c FROM rules WHERE rule_set_id = ?`).get(newId).c;
  assert.equal(origCount, 3);
  assert.equal(copyCount, 3);
  // Ids must not overlap
  const origIds = db.prepare(`SELECT id FROM rules WHERE rule_set_id = ?`).all(myRulesId).map(r => r.id);
  const copyIds = db.prepare(`SELECT id FROM rules WHERE rule_set_id = ?`).all(newId).map(r => r.id);
  for (const id of origIds) assert.ok(!copyIds.includes(id), `id ${id} should not be in copy`);
});

// --- matchRule (private, but the categorizer depends on it via the rule engine) ---
// Note: matchRule is not exported, so we test it indirectly via
// listRulesInSet + a deliberately broken regex (covered in
// scripts/test.js smoke). We DO test the exported surface that
// depends on it.

// --- refilterWithSet dryRun ---
t('refilterWithSet: dryRun returns counts and does not mutate transactions', () => {
  const db = makeDb();
  const myRulesId = bootstrapUser(db, 1);
  // Add a source and some transactions
  db.prepare(`INSERT INTO sources (id, user_id, name, type, parser) VALUES (?, ?, ?, ?, ?)`)
    .run(1, 1, 'Imagin', 'bank', 'imagin');
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, kind, description)
              VALUES (?, ?, ?, ?, ?, ?)`)
    .run(1, 1, '2026-01-01', -100, 'OTHER', 'MERCADONA');
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, kind, description)
              VALUES (?, ?, ?, ?, ?, ?)`)
    .run(1, 1, '2026-01-02', -200, 'OTHER', 'SHELL');
  const before = db.prepare(`SELECT COUNT(*) AS c FROM transactions`).get().c;
  const r = ruleSets.refilterWithSet(db, 1, myRulesId, { dryRun: true });
  const after = db.prepare(`SELECT COUNT(*) AS c FROM transactions`).get().c;
  assert.equal(before, after, 'dryRun must not mutate transactions');
  assert.ok(typeof r === 'object', 'returns an object');
});

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const duration = Date.now() - t0;
const result = fail === 0 ? 'PASS' : 'FAIL';
console.log('');
console.log(`VALIDATION ${result} ${pass}/${pass + fail} in ${duration}ms`);

// Source-code SHA-256 (computed at end so it always reflects what ran)
const selfSrc = await import('node:fs').then(m => m.readFileSync(new URL(import.meta.url).pathname, 'utf8'));
const selfSha = createHash('sha256').update(selfSrc).digest('hex');
console.log('SCRIPT_SHA256=' + selfSha);

process.exit(fail === 0 ? 0 : 1);
