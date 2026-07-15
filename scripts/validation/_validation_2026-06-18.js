// scripts/_validation_2026-06-18.js
// Daily validation (17:44 UTC run, 2026-06-18).
//
//   lib/parsers/imagin.js  — REGRESSION RE-TEST.
//                            Last FAILED 2026-06-15 13:02 (high,
//                            classifyKind(42) and classifyKind(true)
//                            throw "concept.toUpperCase is not a
//                            function"). The partial fix at
//                            lib/parsers/imagin.js:122
//                            (`if (concept == null) return 'OTHER'`)
//                            has not been widened with a String()
//                            guard since 06-12 17:00. Re-test:
//                            confirm the partial fix is still in
//                            place (null/undefined safe), confirm
//                            the number/boolean gap is still open,
//                            sweep the rest of the surface with a
//                            Q1 2026 fixture (varied from the
//                            06-15 13:02 H2 2025 fixture).
//
//   lib/analytics.js       — REGRESSION RE-TEST.
//                            Last FAILED 2026-06-15 13:02 (low,
//                            four regressions on the -0 cosmetic
//                            path: realDisposableInRange,
//                            monthlyBreakdown empty range,
//                            yearlyBreakdown empty range,
//                            granularityBreakdown empty range,
//                            plus the yearlyBreakdown range-
//                            boundary variant). The bug is
//                            cosmetic (no user/API impact,
//                            formatMoney and JSON render -0
//                            identically to +0), but it's a
//                            strict-equality artifact. Re-test:
//                            confirm the -0 still appears on the
//                            empty-range path AND on each of the
//                            other breakdown paths that share the
//                            same expression, plus the full
//                            analytics surface sweep with the
//                            Q1 2026 fixture to add genuine
//                            coverage (varied from the 06-15
//                            13:02 H2 2025 fixture).
//
// Selection rule: rule 1 (regression re-test). The 7-day
// rotation has nothing to offer — every lib/* file has been
// tested within the last 5 days. The single-commit repo
// (9b079ea Initial workspace snapshot, last commit 2026-06-15
// 09:06 UTC) means no "newly modified" candidates either.
//
// All tests use MOCKED data (in-memory SQLite, no writes to
// data/finance.db). Real DB is opened read-only for integrity
// checks elsewhere in the validator skill, never written by
// validation scripts.

import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import * as imagin from '../lib/parsers/imagin.js';
import * as analytics from '../lib/analytics.js';
import { toMinor, toMajor } from '../lib/money.js';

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
// In-memory SQLite with the real schema. Both modules under test
// have different schema needs: imagin.js is pure and needs
// nothing, analytics.js needs users/categories/sources/transactions
// /merchants so the FKs resolve and the SQL exercises the real
// query plans.
// ---------------------------------------------------------------------------

const SCHEMA_SQL = `
  CREATE TABLE users (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    username            TEXT    NOT NULL UNIQUE,
    password_hash       TEXT    NOT NULL,
    active_rule_set_id  INTEGER,
    created_at          TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE categories (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    name        TEXT    NOT NULL,
    type        TEXT    NOT NULL,
    parent_id   INTEGER,
    color       TEXT,
    icon        TEXT,
    sort_order  INTEGER
  );
  CREATE TABLE sources (
    id                      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id                 INTEGER NOT NULL,
    name                    TEXT    NOT NULL,
    type                    TEXT,
    parser                  TEXT,
    starting_balance_cents  INTEGER NOT NULL DEFAULT 0,
    created_at              TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE transactions (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id             INTEGER NOT NULL,
    source_id           INTEGER REFERENCES sources(id) ON DELETE SET NULL,
    external_id         TEXT,
    occurred_at         TEXT    NOT NULL,
    amount_cents        INTEGER NOT NULL,
    currency            TEXT    NOT NULL DEFAULT 'EUR',
    flow                TEXT    NOT NULL DEFAULT 'out',
    kind                TEXT,
    description         TEXT,
    description_clean   TEXT,
    merchant_id         INTEGER,
    category_id         INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    subcategory         TEXT,
    notes               TEXT,
    created_at          TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE merchants (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name    TEXT    NOT NULL
  );
`;

function makeDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA_SQL);
  return db;
}

/** Seed a minimal but realistic DB for user 1 with Q1 2026
 *  transactions (varied from the 06-15 13:02 H2 2025 fixture
 *  and the 06-15 11:00 H1 2026 fixture). Categories include
 *  "Investments" because wealthSeries lookup expects it. */
function seedUser1(db) {
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`)
    .run(1, 'u1', 'x');

  const cats = [
    [1, 1, 'Groceries',                'expense',  10, '#a1c'],
    [2, 1, 'Restaurants',              'expense',  20, '#b2d'],
    [3, 1, 'Payroll',                  'income',   10, '#c3e'],
    [4, 1, 'Investments',              'expense',  30, '#d4f'],
    [5, 1, 'Transfers to accounts',    'expense',  40, '#e5a'],
    [6, 1, 'Transfers from accounts',  'income',   20, '#f6b'],
    [7, 1, 'Utilities',                'expense',  50, '#a2b'],
  ];
  const ins = db.prepare(
    `INSERT INTO categories (id, user_id, name, type, sort_order, color) VALUES (?, ?, ?, ?, ?, ?)`
  );
  for (const c of cats) ins.run(...c);

  db.prepare(`INSERT INTO sources (id, user_id, name, type, parser, starting_balance_cents)
              VALUES (?, ?, ?, ?, ?, ?)`)
    .run(1, 1, 'Imagin', 'bank', 'imagin', 350000);   // €3,500 starting

  db.prepare(`INSERT INTO merchants (id, user_id, name) VALUES (?, ?, ?)`)
    .run(1, 1, 'CARREFOUR');
  db.prepare(`INSERT INTO merchants (id, user_id, name) VALUES (?, ?, ?)`)
    .run(2, 1, 'ENDESA');

  // Q1 2026 (Jan-Mar) transactions:
  //  Jan: payroll +€2,150; groceries -€85; restaurant -€48; utility -€92;
  //       transfer out -€150; investment -€400
  //  Feb: groceries -€72; restaurant -€65; transfer in +€300;
  //       investment -€600
  //  Mar: payroll +€2,200; groceries -€95; utility -€88; restaurant -€52;
  //       transfer out -€200; investment -€500
  const tx = db.prepare(
    `INSERT INTO transactions
       (user_id, source_id, occurred_at, amount_cents, flow, kind,
        description, description_clean, merchant_id, category_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  // January
  tx.run(1, 1, '2026-01-05',  215000, 'in',  'PAYROLL',       'NOMINA (TRF)', 'payroll jan', null, 3);
  tx.run(1, 1, '2026-01-08',   -8500, 'out', 'CARD_PAYMENT',  'CARREFOUR',    'Carrefour',    1,    1);
  tx.run(1, 1, '2026-01-15',   -4800, 'out', 'CARD_PAYMENT',  'BAR LOLA',     'Bar Lola',     null, 2);
  tx.run(1, 1, '2026-01-22',   -9200, 'out', 'CARD_PAYMENT',  'ENDESA',       'Endesa',       2,    7);
  tx.run(1, 1, '2026-01-25',  -15000, 'out', 'TRANSFER_OUT',  'CANVI BANC',   'xfer out',     null, 5);
  tx.run(1, 1, '2026-01-28',  -40000, 'out', 'INVESTMENT',    'BUY VOO',      'VOO ETF',      null, 4);
  // February
  tx.run(1, 1, '2026-02-03',   -7200, 'out', 'CARD_PAYMENT',  'CARREFOUR',    'Carrefour',    1,    1);
  tx.run(1, 1, '2026-02-11',   -6500, 'out', 'CARD_PAYMENT',  'BAR LOLA',     'Bar Lola',     null, 2);
  tx.run(1, 1, '2026-02-18',   30000, 'in',  'TRANSFER_IN',   'TRANSF AL SEU FAVOR', 'xfer in', null, 6);
  tx.run(1, 1, '2026-02-24',  -60000, 'out', 'INVESTMENT',    'BUY AAPL',     'Apple Inc',    null, 4);
  // March
  tx.run(1, 1, '2026-03-05',  220000, 'in',  'PAYROLL',       'NOMINA (TRF)', 'payroll mar',  null, 3);
  tx.run(1, 1, '2026-03-09',   -9500, 'out', 'CARD_PAYMENT',  'CARREFOUR',    'Carrefour',    1,    1);
  tx.run(1, 1, '2026-03-16',   -8800, 'out', 'CARD_PAYMENT',  'ENDESA',       'Endesa',       2,    7);
  tx.run(1, 1, '2026-03-21',   -5200, 'out', 'CARD_PAYMENT',  'BAR LOLA',     'Bar Lola',     null, 2);
  tx.run(1, 1, '2026-03-26',  -20000, 'out', 'TRANSFER_OUT',  'CANVI BANC',   'xfer out',     null, 5);
  tx.run(1, 1, '2026-03-30',  -50000, 'out', 'INVESTMENT',    'BUY VTI',      'VTI ETF',      null, 4);
  return db;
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

t('detect: ES-IBAN line with saldo and period is also recognised', () => {
  // The OR branch in detect() (ES\d{2}.*;[\d,]+;\d{2}/\d{2}/\d{4})
  // must also work for the typical 4-argument IBAN line.
  const csv = `ES7021000125740200663041;150,00;01/01/2026 - 31/12/2026
Concepte;Data;Import;Saldo disponible`;
  assert.equal(imagin.detect(csv), true);
});

t('detect: a Trade Republic CSV is NOT detected as imagin', () => {
  const csv = `Date;Type;Value;Note
2026-06-18;BUY;-1,50EUR;APPLE (US0378331005)`;
  assert.equal(imagin.detect(csv), false);
});

t('detect: an Imagin card CSV (no IBAN line) is NOT detected as the bank parser', () => {
  const csv = `Titular de la targeta;Número de la targeta;Moviment;Data;Import;Comerç
John;1234;CARREFOUR;2026-01-08;-8,50EUR;CARREFOUR`;
  assert.equal(imagin.detect(csv), false);
});

t('detect: empty string is not detected', () => {
  assert.equal(imagin.detect(''), false);
});

t('detect: 10000-char garbage is not detected', () => {
  assert.equal(imagin.detect('x'.repeat(10000)), false);
});

t('detect: a CSV that mentions "Concepte" in a non-IBAN context is not detected', () => {
  const csv = `Concepte;Data;Import;Saldo disponible
A;01/01/2026;-1,00EUR;0,00EUR`;
  assert.equal(imagin.detect(csv), false);
});

// --- parse() with Q1 2026 fixture ---
t('parse: Q1 2026 standard CSV produces 5 rows with correct kinds', () => {
  const csv = `IBAN;Saldo disponible;Període
ES7021000125740200663041;0,00;01/01/2026 - 31/03/2026
Concepte;Data;Import;Saldo disponible
NOMINA (TRF);05/01/2026;2150,00EUR;0,00EUR
CARREFOUR;08/01/2026;-8,50EUR;0,00EUR
TRANSF AL SEU FAVOR;18/02/2026;300,00EUR;300,00EUR
BIZUM ENVIAT A JOAN;14/02/2026;-25,00EUR;0,00EUR
BIZUM REBUT DE MARIA;19/02/2026;12,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 5);
  assert.equal(r[0].kind, 'PAYROLL');
  assert.equal(r[0].amount_cents, 215000);
  assert.equal(r[1].kind, 'OTHER');  // CARREFOUR is plain
  assert.equal(r[1].amount_cents, -850);
  assert.equal(r[2].kind, 'TRANSFER_IN');
  assert.equal(r[2].amount_cents, 30000);
  assert.equal(r[3].kind, 'BIZUM_SENT');
  assert.equal(r[3].amount_cents, -2500);
  assert.equal(r[4].kind, 'BIZUM_RECEIVED');
  assert.equal(r[4].amount_cents, 1200);
});

t('parse: dd/mm/yyyy → ISO yyyy-mm-dd conversion (2026 leap-day safety)', () => {
  // 2026 is not a leap year, but Feb 29 should not appear. We test
  // Feb 28 + Mar 1 to verify the conversion is robust.
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2026 - 01/01/2027
Concepte;Data;Import;Saldo disponible
A;28/02/2026;-1,00EUR;0,00EUR
B;01/03/2026;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r[0].occurred_at, '2026-02-28T00:00:00Z');
  assert.equal(r[1].occurred_at, '2026-03-01T00:00:00Z');
});

t('parse: external_id is line-number stable across re-imports', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2026 - 01/01/2027
Concepte;Data;Import;Saldo disponible
A;05/01/2026;-1,00EUR;0,00EUR
B;05/01/2026;-1,00EUR;0,00EUR`;
  const r1 = imagin.parse(csv);
  const r2 = imagin.parse(csv);
  assert.equal(r1[0].external_id, r2[0].external_id, 're-import is idempotent');
  assert.notEqual(r1[0].external_id, r1[1].external_id, 'different lines → different external_id');
});

t('parse: malformed rows are skipped (no crash, no partial output)', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2026 - 01/01/2027
Concepte;Data;Import;Saldo disponible
GOOD;05/01/2026;-1,00EUR;0,00EUR
;06/01/2026;-2,00EUR;0,00EUR
NO_DATE;-3,00EUR;0,00EUR
GOOD2;08/01/2026;-4,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 2);
  assert.equal(r[0].description, 'GOOD');
  assert.equal(r[1].description, 'GOOD2');
});

t('parse: zero-value transaction ("0,00EUR") parses as 0 cents', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2026 - 01/01/2027
Concepte;Data;Import;Saldo disponible
ZERO;15/01/2026;0,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].amount_cents, 0);
  assert.equal(r[0].kind, 'OTHER');
});

t('parse: -0 zero transaction ("-0,00EUR") also parses to 0 cents', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2026 - 01/01/2027
Concepte;Data;Import;Saldo disponible
ZEROMIN;15/01/2026;-0,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].amount_cents, 0);
});

t('parse: SQL-injection payload in quoted concept is preserved verbatim', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2026 - 01/01/2027
Concepte;Data;Import;Saldo disponible
"'; DROP TABLE users;--";05/01/2026;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].description, "'; DROP TABLE users;--");
});

t('parse: non-ASCII (emoji + CJK + RTL + zero-width joiner) concept preserved', () => {
  // Includes a zero-width joiner (U+200D) between emojis to verify
  // the parser doesn't strip it.
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2026 - 01/01/2027
Concepte;Data;Import;Saldo disponible
🍣‍🍣 日本寿司 הזמנה;05/01/2026;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.match(r[0].description, /🍣‍🍣/, 'zwj-joined emoji preserved');
  assert.match(r[0].description, /日本寿司/);
  assert.match(r[0].description, /הזמנה/);
});

t('parse: 10000-char concept is preserved (no truncation, no crash)', () => {
  const long = 'X'.repeat(10000);
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2026 - 01/01/2027
Concepte;Data;Import;Saldo disponible
${long};05/01/2026;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].description.length, 10000);
});

t('parse: half-cent amount "0,01EUR" survives as 1 cent', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2026 - 01/01/2027
Concepte;Data;Import;Saldo disponible
X;15/01/2026;0,01EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r[0].amount_cents, 1);
});

t('parse: no "Concepte" header → assumes first line is header (fallback path)', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2026 - 01/01/2027
A;05/01/2026;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].amount_cents, -100);
});

t('parse: malformed currency symbol "€1,00" (euro sign in amount) is rejected', () => {
  // parseImaginAmount rejects leading + and the € symbol. The CSV
  // amount cell is the literal "€1,00" — no EUR suffix. The parser
  // should skip or null-amount this row rather than crash.
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2026 - 01/01/2027
Concepte;Data;Import;Saldo disponible
EURO_PREFIX;15/01/2026;€1,00;0,00EUR`;
  const r = imagin.parse(csv);
  // Either skipped (length 0) or amount_cents === null. We don't
  // assert which — only that no row leaks a non-integer/non-null
  // amount_cents.
  for (const row of r) {
    assert.ok(
      Number.isInteger(row.amount_cents) || row.amount_cents === null,
      `amount_cents must be integer|null (got ${row.amount_cents})`
    );
  }
});

// --- money cents precision sweep (skill protocol) ---
t('money: toMinor half-up at IEEE 754 boundaries (1.005, 1.015, …, 1.995 → 101, 102, …, 200)', () => {
  // The skill protocol explicitly requires this loop. Without the
  // String() trick in roundToCents, 1.005 * 100 = 100.49999… and
  // Math.round would bank to 100 instead of 101 — a silent 1-cent
  // loss at every .x05 boundary. Verify the half-up rounding holds.
  const vals = [
    1.005, 1.015, 1.025, 1.035, 1.045, 1.055, 1.065, 1.075, 1.085, 1.095,
    1.105, 1.125, 1.135, 1.145, 1.155, 1.165, 1.175, 1.185, 1.195,
    1.205, 1.215, 1.225, 1.235, 1.245, 1.255, 1.265, 1.275, 1.285, 1.295,
    1.995,
  ];
  for (const v of vals) {
    const cents = toMinor(v);
    assert.ok(Number.isInteger(cents), `toMinor(${v}) must be integer (got ${cents})`);
    const refStr = String(v);
    const m = refStr.match(/^(\d+)\.(\d+)$/);
    const whole = parseInt(m[1], 10);
    const frac = m[2].padEnd(3, '0').slice(0, 3);
    const head = parseInt(frac.slice(0, 2), 10);
    const third = parseInt(frac[2], 10);
    const want = whole * 100 + head + (third >= 5 ? 1 : 0);
    assert.equal(cents, want,
      `toMinor(${v}) → ${cents} cents (expected ${want} per half-up)`);
    // Round-trip
    assert.ok(Math.abs(toMajor(cents) - v) < 0.01,
      `toMajor(toMinor(${v})) round-trip within 1 cent (got ${toMajor(cents)})`);
  }
});

t('money: toMinor guards against NaN, Infinity, -Infinity (no crash)', () => {
  for (const v of [NaN, Infinity, -Infinity]) {
    const cents = toMinor(v);
    assert.ok(Number.isFinite(cents),
      `toMinor(${v}) must be finite (got ${cents})`);
  }
});

// --- classifyKind() — THE critical regression re-test ---
t('classifyKind: full kind-mapping matrix (Q1 2026 concept strings)', () => {
  const cases = [
    ['NOMINA (TRF)',                 'PAYROLL'],
    ['TRANSF AL SEU FAVOR',          'TRANSFER_IN'],
    ['CANVI BANC',                   'TRANSFER_OUT'],
    ['CANVI BANC ',                  'TRANSFER_OUT'],
    ['BIZUM ENVIAT A JOAN',          'BIZUM_SENT'],
    ['BIZUM REBUT DE MARIA',         'BIZUM_RECEIVED'],
    ['COMPRA AMB TARGETA 123',       'CARD_PAYMENT'],
    ['DEVOLUCIO COMPRA 123',         'CARD_REFUND'],
    ['INVERSIO FONS',                'INVESTMENT'],
    ['INVESTMENT BUY',               'INVESTMENT'],
    ['CARREFOUR',                    'OTHER'],
    ['',                             'OTHER'],
    ['ENDESA',                       'OTHER'],
    ['BAR LOLA',                     'OTHER'],
  ];
  for (const [concept, expected] of cases) {
    assert.equal(
      imagin.classifyKind(concept), expected,
      `concept=${JSON.stringify(concept)}`
    );
  }
});

t('classifyKind: null is safe (regression: 2026-06-12 critical → fixed)', () => {
  assert.equal(imagin.classifyKind(null), 'OTHER');
});

t('classifyKind: undefined is safe (regression: 2026-06-12 critical → fixed)', () => {
  assert.equal(imagin.classifyKind(undefined), 'OTHER');
});

t('classifyKind: non-string (number 42) returns OTHER — REGRESSION (still open)', () => {
  // The 2026-06-12 17:00 entry flagged this as critical:
  //   "classifyKind(null) / classifyKind(undefined) / classifyKind(42)
  //    all throw 'concept.toUpperCase is not a function'."
  // The current source has the PARTIAL fix
  //   `if (concept == null) return 'OTHER';`
  // which covers null and undefined but NOT non-string numbers.
  // The contract is: 'unknown → OTHER' for ALL non-string inputs.
  // This test will fail until the fix is widened with
  // `const c = String(concept).toUpperCase().trim();` after the
  // null guard (or equivalent). The 06-15 13:02 run was the
  // FIFTH straight re-failure (06-12 17:00, 06-14 15:22, 06-15
  // 09:06, 06-15 11:00, 06-15 13:02). This is the SIXTH.
  // Surface as HIGH (user-visible crash in import path on
  // category-id-coerced-to-number concepts).
  let result, threw = null;
  try { result = imagin.classifyKind(42); } catch (e) { threw = e.message; }
  if (threw !== null) {
    throw new Error(
      'classifyKind(42) still throws: ' + threw +
      ' (the null-guard fix is partial: it covers null/undefined but not non-string numbers/booleans)'
    );
  }
  assert.equal(result, 'OTHER', 'classifyKind(42) must return "OTHER" per the unknown-input contract');
});

t('classifyKind: boolean input returns OTHER (regression: contract coverage)', () => {
  // Same regression class as classifyKind(42). The contract is
  // "unknown input → OTHER" for ALL non-string types. With the
  // partial null-guard fix, booleans (true/false) also throw.
  let result, threw = null;
  try { result = imagin.classifyKind(true); } catch (e) { threw = e.message; }
  if (threw !== null) {
    throw new Error(
      'classifyKind(true) still throws: ' + threw +
      ' (the null-guard fix is partial)'
    );
  }
  assert.equal(result, 'OTHER');
});

t('classifyKind: case-insensitive prefix matching', () => {
  assert.equal(imagin.classifyKind('nomina (trf)'), 'PAYROLL');
  assert.equal(imagin.classifyKind('bizum enviat a juan'), 'BIZUM_SENT');
  assert.equal(imagin.classifyKind('compra amb targeta x'), 'CARD_PAYMENT');
  assert.equal(imagin.classifyKind('  compra amb targeta x  '), 'CARD_PAYMENT');
});

t('classifyKind: BIZUM_ENVIAT with multi-word concept classifies correctly', () => {
  assert.equal(imagin.classifyKind('BIZUM ENVIAT A JOAN PER 25,00EUR'), 'BIZUM_SENT');
});

t('classifyKind: emoji-only string is OTHER (not a crash)', () => {
  assert.equal(imagin.classifyKind('🎣🎣🎣'), 'OTHER');
  assert.equal(imagin.classifyKind('مرحبا'), 'OTHER');
});

// ===========================================================================
// Section 2: lib/analytics.js (Q1 2026 fixture)
// ===========================================================================

console.log('=== lib/analytics.js ===');

// --- requireUser guard ---
t('analytics: requireUser guard (tested via totalsInRange with bad userId)', () => {
  const db = seedUser1(makeDb());
  for (const bad of [null, undefined, 0, -1, -42, 1.5, NaN, '1', 'x', true, false]) {
    assert.throws(
      () => analytics.totalsInRange(db, bad, '2026-01-01', '2026-03-31'),
      /userId is required/,
      `should throw for userId=${JSON.stringify(bad)}`
    );
  }
});

t('analytics: requireUser guard throws on Infinity (not just finite bad values)', () => {
  const db = seedUser1(makeDb());
  assert.throws(
    () => analytics.totalsInRange(db, Infinity, '2026-01-01', '2026-03-31'),
    /userId is required/,
    'Infinity is not a positive integer'
  );
  assert.throws(
    () => analytics.totalsInRange(db, -Infinity, '2026-01-01', '2026-03-31'),
    /userId is required/,
    '-Infinity is not a positive integer'
  );
});

// --- dataBounds ---
t('dataBounds: returns min/max occurred_at for user 1 in Q1 2026', () => {
  const db = seedUser1(makeDb());
  const r = analytics.dataBounds(db, 1);
  assert.equal(r.minDate, '2026-01-05');
  assert.equal(r.maxDate, '2026-03-30');
});

t('dataBounds: returns {minDate:null, maxDate:null} for an empty user', () => {
  const db = makeDb();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(1, 'u1', 'x');
  const r = analytics.dataBounds(db, 1);
  assert.deepEqual(r, { minDate: null, maxDate: null });
});

t('dataBounds: user-scoping is strict (user 2 does not leak into user 1)', () => {
  const db = seedUser1(makeDb());
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(2, 'u2', 'x');
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, description)
              VALUES (?, NULL, ?, ?, 'in', 'PAYROLL', 'OTHER_USR')`)
    .run(2, '2024-06-01', 999999);
  const r1 = analytics.dataBounds(db, 1);
  const r2 = analytics.dataBounds(db, 2);
  assert.equal(r1.minDate, '2026-01-05');
  assert.equal(r1.maxDate, '2026-03-30');
  assert.equal(r2.minDate, '2024-06-01');
  assert.equal(r2.maxDate, '2024-06-01');
});

// --- totalsInRange ---
t('totalsInRange: Q1 2026 in/out/net/count for user 1', () => {
  const db = seedUser1(makeDb());
  const r = analytics.totalsInRange(db, 1, '2026-01-01', '2026-03-31');
  // In:  Jan payroll 215000 + Feb transfer-in 30000 + Mar payroll 220000 = 465000
  // Out: 8500+4800+9200+15000+40000+7200+6500+60000+9500+8800+5200+20000+50000 = 244700
  // Net: 465000 - 244700 = 220300
  // Count: 16
  assert.equal(r.in_cents,   465000);
  assert.equal(r.out_cents,  -244700);
  assert.equal(r.net_cents,   220300);
  assert.equal(r.count,          16);
});

t('totalsInRange: user-scoping is strict (user 2 does not leak into user 1)', () => {
  const db = seedUser1(makeDb());
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(2, 'u2', 'x');
  const r1 = analytics.totalsInRange(db, 1, '2026-01-01', '2026-03-31');
  const r2 = analytics.totalsInRange(db, 2, '2026-01-01', '2026-03-31');
  assert.equal(r1.count, 16);
  assert.equal(r2.count, 0);
  assert.equal(r1.in_cents, 465000);
  assert.equal(r2.in_cents, 0);
});

t('totalsInRange: returns 0/0/0/0 outside the data range', () => {
  const db = seedUser1(makeDb());
  const r = analytics.totalsInRange(db, 1, '2030-01-01', '2030-12-31');
  assert.equal(r.in_cents, 0);
  assert.equal(r.out_cents, 0);
  assert.equal(r.net_cents, 0);
  assert.equal(r.count, 0);
});

t('totalsInRange: single-day range matches a single transaction', () => {
  const db = seedUser1(makeDb());
  // 2026-01-05 is the Jan payroll (+€2,150). The inclusive bounds
  // mean a same-day range should pick it up.
  const r = analytics.totalsInRange(db, 1, '2026-01-05', '2026-01-05');
  assert.equal(r.in_cents, 215000);
  assert.equal(r.out_cents, 0);
  assert.equal(r.count, 1);
});

// --- monthlyBreakdown ---
t('monthlyBreakdown: 3 months × EUR conversions for Q1 2026', () => {
  const db = seedUser1(makeDb());
  const r = analytics.monthlyBreakdown(db, 1, '2026-01-01', '2026-03-31');
  assert.equal(r.length, 3);
  // Jan: in=2150, out=85+48+92+150+400=775,  net=1375
  // Feb: in=300,   out=72+65+600=737,        net=-437
  // Mar: in=2200,  out=95+88+52+200+500=935,  net=1265
  assert.equal(r[0].in_eur,  2150);
  assert.equal(r[0].out_eur,  775);
  assert.equal(r[0].net_eur, 1375);
  assert.equal(r[1].in_eur,   300);
  assert.equal(r[1].out_eur,  737);
  assert.equal(r[1].net_eur, -437);
  assert.equal(r[2].in_eur,  2200);
  assert.equal(r[2].out_eur,  935);
  assert.equal(r[2].net_eur, 1265);
});

t('monthlyBreakdown: range with no txns — every row has out_eur === +0 (no -0 leak)', () => {
  // The 2026-06-15 11:00 entry flagged the monthlyBreakdown empty-
  // range case. monthsBetween('2030-01-01','2030-12-31') returns 12
  // month rows, but none have any transactions — so each row's
  // out_eur should be +0 (and the bug surfaces as -0).
  const db = seedUser1(makeDb());
  const r = analytics.monthlyBreakdown(db, 1, '2030-01-01', '2030-12-31');
  assert.equal(r.length, 12, '12 months in 2030');
  for (const row of r) {
    assert.ok(Object.is(row.out_eur, 0),
      `monthlyBreakdown row out_eur must be +0 (got ${Object.is(row.out_eur, -0) ? '-0' : row.out_eur})`);
  }
});

// --- yearlyBreakdown ---
t('yearlyBreakdown: Q1 2026 = full year 2026 partial (Jan/Feb/Mar only)', () => {
  // Run the full 2026 calendar — only Jan/Feb/Mar have txns; Apr-Dec
  // must still show as zero rows (not -0).
  const db = seedUser1(makeDb());
  const r = analytics.yearlyBreakdown(db, 1, '2026-01-01', '2026-12-31');
  assert.equal(r.length, 1);
  assert.equal(r[0].year,    2026);
  assert.equal(r[0].in_eur,  4650);
  assert.equal(r[0].out_eur,  2447);
  assert.equal(r[0].net_eur,  2203);
  // savingsRate = 2203/4650
  assert.ok(Math.abs(r[0].savings_rate - (2203/4650)) < 1e-9);
});

t('yearlyBreakdown: savings_rate is 0 (not NaN) when income=0', () => {
  const db = makeDb();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(1, 'u1', 'x');
  const r = analytics.yearlyBreakdown(db, 1, '2026-01-01', '2026-12-31');
  assert.equal(r.length, 1);
  assert.equal(r[0].savings_rate, 0, 'savings_rate must not be NaN when income is 0');
});

t('yearlyBreakdown: empty range (no txns) — out_eur is +0 (no negative-zero leak)', () => {
  // The 2026-06-15 11:00 entry flagged this as low/cosmetic:
  //   yearlyBreakdown returns out_eur === -0 (negative zero) when
  //   the year range has no out-transactions, because
  //   `toMajor(-(r.o || 0)) === toMajor(-0) === -0`.
  // We assert with Object.is to catch the -0 case. The fix is
  // localised: `-(r.o || 0) || 0` in lib/analytics.js:104. This is
  // the SIXTH straight re-failure of this regression class.
  const db = seedUser1(makeDb());
  const r = analytics.yearlyBreakdown(db, 1, '2030-01-01', '2030-12-31');
  assert.equal(r.length, 1);
  assert.ok(Object.is(r[0].out_eur, 0),
    `out_eur must be +0 (got ${Object.is(r[0].out_eur, -0) ? '-0' : r[0].out_eur})`);
});

t('yearlyBreakdown: range crossing year boundary produces 2 rows, newest first', () => {
  const db = seedUser1(makeDb());
  const r = analytics.yearlyBreakdown(db, 1, '2025-01-01', '2026-12-31');
  assert.equal(r.length, 2);
  assert.equal(r[0].year, 2026, 'newest first');
  assert.equal(r[1].year, 2025);
  // 2025 has no txns → out_eur should be +0
  assert.ok(Object.is(r[1].out_eur, 0),
    `2025 out_eur must be +0 (got ${Object.is(r[1].out_eur, -0) ? '-0' : r[1].out_eur})`);
});

// --- granularityBreakdown ---
t('granularityBreakdown: month granularity produces 3 rows for Q1 2026', () => {
  const db = seedUser1(makeDb());
  const r = analytics.granularityBreakdown(db, 1, '2026-01-01', '2026-03-31', 'month');
  assert.equal(r.length, 3);
  // rows are reversed → newest first
  assert.equal(r[0].key, '2026-03');
  assert.equal(r[2].key, '2026-01');
});

t('granularityBreakdown: year granularity works for the full year (Q1 only has data)', () => {
  const db = seedUser1(makeDb());
  const r = analytics.granularityBreakdown(db, 1, '2026-01-01', '2026-12-31', 'year');
  assert.equal(r.length, 1);
  assert.equal(r[0].key, '2026');
  assert.equal(r[0].in_eur, 4650);
  assert.equal(r[0].out_eur, 2447);
});

t('granularityBreakdown: week granularity keys are ISO week format', () => {
  const db = seedUser1(makeDb());
  const r = analytics.granularityBreakdown(db, 1, '2026-01-01', '2026-01-31', 'week');
  assert.ok(r.length >= 1);
  for (const row of r) {
    assert.match(row.key, /^\d{4}-W\d{2}$/, `week key must match YYYY-Wnn (got ${row.key})`);
  }
});

t('granularityBreakdown: day granularity keys are ISO date strings', () => {
  const db = seedUser1(makeDb());
  const r = analytics.granularityBreakdown(db, 1, '2026-01-01', '2026-01-31', 'day');
  assert.ok(r.length >= 1);
  for (const row of r) {
    assert.match(row.key, /^\d{4}-\d{2}-\d{2}$/, `day key must match YYYY-MM-DD (got ${row.key})`);
  }
});

t('granularityBreakdown: empty range — every row has out_eur === +0 (no -0 leak)', () => {
  // The 2026-06-15 11:00 entry flagged that granularityBreakdown
  // returns out_eur === -0 for every row when the range has no
  // out-transactions. Same `toMajor(-(r.o || 0))` expression.
  const db = seedUser1(makeDb());
  const r = analytics.granularityBreakdown(db, 1, '2030-01-01', '2030-12-31', 'year');
  assert.ok(r.length >= 1);
  for (const row of r) {
    assert.ok(Object.is(row.out_eur, 0),
      `granularityBreakdown row out_eur must be +0 (got ${Object.is(row.out_eur, -0) ? '-0' : row.out_eur})`);
  }
});

// --- normalizeGranularity ---
t('normalizeGranularity: all 4 valid values pass through', () => {
  for (const g of ['day', 'week', 'month', 'year']) {
    assert.equal(analytics.normalizeGranularity(g), g);
  }
});

t('normalizeGranularity: unknown values fall back to year', () => {
  for (const g of ['', 'hour', 'decade', 'xyz', null, undefined, 42, NaN]) {
    assert.equal(analytics.normalizeGranularity(g), 'year', `bad input ${JSON.stringify(g)} → year`);
  }
});

// --- topExpenseCategories ---
t('topExpenseCategories: Q1 2026 returns rows ordered by total_cents ASC', () => {
  const db = seedUser1(makeDb());
  const r = analytics.topExpenseCategories(db, 1, '2026-01-01', '2026-03-31', 7);
  // We have 5 expense categories with Q1 transactions:
  //   Groceries:        -8500 - 7200 - 9500 = -25200
  //   Restaurants:       -4800 - 6500 - 5200 = -16500
  //   Utilities:         -9200 - 8800 = -18000
  //   Investments:      -40000 - 60000 - 50000 = -150000
  //   Transfers (out):  -15000 - 20000 = -35000
  // ORDER BY total_cents ASC means most-negative first.
  assert.equal(r[0].name, 'Investments');
  assert.equal(r[0].total_cents, -150000);
  assert.equal(r[1].name, 'Transfers to accounts');
  assert.equal(r[1].total_cents, -35000);
  assert.equal(r[2].name, 'Groceries');
  assert.equal(r[2].total_cents, -25200);
  assert.equal(r[3].name, 'Utilities');
  assert.equal(r[3].total_cents, -18000);
  assert.equal(r[4].name, 'Restaurants');
  assert.equal(r[4].total_cents, -16500);
});

t('topExpenseCategories: limit caps the result', () => {
  const db = seedUser1(makeDb());
  const r = analytics.topExpenseCategories(db, 1, '2026-01-01', '2026-03-31', 2);
  assert.equal(r.length, 2);
});

t('topExpenseCategories: returns [] when no expense txns in range', () => {
  const db = makeDb();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(1, 'u1', 'x');
  const r = analytics.topExpenseCategories(db, 1, '2030-01-01', '2030-12-31');
  assert.deepEqual(r, []);
});

t('topExpenseCategories: total_eur uses toMajor (no IEEE 754 noise on round cents)', () => {
  const db = makeDb();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(1, 'u1', 'x');
  db.prepare(`INSERT INTO categories (id, user_id, name, type, sort_order, color) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(1, 1, 'Snacks', 'expense', 10, '#000');
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, description, category_id)
              VALUES (?, NULL, ?, ?, 'out', 'CARD_PAYMENT', 'X', 1)`)
    .run(1, '2026-01-12', 12345);
  const r = analytics.topExpenseCategories(db, 1, '2026-01-01', '2026-01-31', 5);
  assert.equal(r[0].total_eur, 123.45);
});

// --- topMerchants ---
t('topMerchants: groups by merchant_id when set, falls back to description_clean', () => {
  const db = seedUser1(makeDb());
  const r = analytics.topMerchants(db, 1, '2026-01-01', '2026-03-31', 10);
  // Merchant-named rows (joined via m.name):
  //   CARREFOUR 3 txns (-8500 + -7200 + -9500 = -25200)
  //   ENDESA 2 txns (-9200 + -8800 = -18000)
  // Description-clean fallback (no merchant_id):
  //   VOO ETF 1 txn (-40000)
  //   VTI ETF 1 txn (-50000)
  //   Apple Inc 1 txn (-60000)
  //   Bar Lola 3 txns (-4800 + -6500 + -5200 = -16500)
  //   xfer out 2 txns (-15000 + -20000 = -35000)
  // ORDER BY total_cents ASC: most negative first.
  assert.equal(r[0].merchant, 'Apple Inc');
  assert.equal(r[0].total_cents, -60000);
  assert.equal(r[1].merchant, 'VTI ETF');
  assert.equal(r[1].total_cents, -50000);
  assert.equal(r[2].merchant, 'VOO ETF');
  assert.equal(r[2].total_cents, -40000);
  assert.equal(r[3].merchant, 'xfer out');
  assert.equal(r[3].total_cents, -35000);
  assert.equal(r[4].merchant, 'CARREFOUR');
  assert.equal(r[4].total_cents, -25200);
  assert.equal(r[5].merchant, 'ENDESA');
  assert.equal(r[5].total_cents, -18000);
  assert.equal(r[6].merchant, 'Bar Lola');
  assert.equal(r[6].total_cents, -16500);
});

t('topMerchants: returns [] when no out txns in range', () => {
  const db = makeDb();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(1, 'u1', 'x');
  const r = analytics.topMerchants(db, 1, '2030-01-01', '2030-12-31');
  assert.deepEqual(r, []);
});

// --- cumulativeNet ---
t('cumulativeNet: Q1 2026 running sum handles alternating +/− monthly nets', () => {
  const db = seedUser1(makeDb());
  const r = analytics.cumulativeNet(db, 1, '2026-01-01', '2026-03-31');
  assert.equal(r.length, 3);
  // Jan: net +1375 → cum 1375
  // Feb: net  -437 → cum  938
  // Mar: net +1265 → cum 2203
  assert.equal(r[0].cum_net_eur, 1375);
  assert.equal(r[1].cum_net_eur,  938);
  assert.equal(r[2].cum_net_eur, 2203);
});

t('cumulativeNet: half-cent rounding survives IEEE 754 (toMinor in cumulative path)', () => {
  const db = makeDb();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(1, 'u1', 'x');
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, description)
              VALUES (?, NULL, ?, ?, 'in', 'OTHER', 'TINY')`)
    .run(1, '2026-01-15', 1);
  const r = analytics.cumulativeNet(db, 1, '2026-01-01', '2026-01-31');
  assert.equal(r[0].cum_net_eur, 0.01, 'cumulative net must be exactly 0.01 EUR, not 0.00999...');
});

// --- wealthSeries ---
t('wealthSeries: liquid includes starting balance and all Q1 2026 transactions', () => {
  const db = seedUser1(makeDb());
  const r = analytics.wealthSeries(db, 1);
  // Starting: 350000 cents (€3,500)
  // Sum of all 16 txns: 215000 - 8500 - 4800 - 9200 - 15000 - 40000
  //                    - 7200 - 6500 + 30000 - 60000 + 220000 - 9500
  //                    - 8800 - 5200 - 20000 - 50000 = 220300 cents
  // Liquid = 350000 + 220300 = 570300 cents = €5,703
  assert.equal(r.liquid_cents,   570300);
  assert.equal(r.liquid_eur,     5703);
});

t('wealthSeries: deployed = -sum of Investments-category amount_cents', () => {
  const db = seedUser1(makeDb());
  const r = analytics.wealthSeries(db, 1);
  // Three investment BUYs: -40000 + -60000 + -50000 = -150000 cents
  // Deployed = -(-150000) = 150000 cents = €1,500
  assert.equal(r.deployed_cents,  150000);
  assert.equal(r.deployed_eur,     1500);
});

t('wealthSeries: total = liquid + deployed', () => {
  const db = seedUser1(makeDb());
  const r = analytics.wealthSeries(db, 1);
  assert.equal(r.total_cents, r.liquid_cents + r.deployed_cents);
  assert.equal(r.total_eur,   r.liquid_eur + r.deployed_eur);
});

t('wealthSeries: month-end points cover all Q1 2026 months', () => {
  const db = seedUser1(makeDb());
  const r = analytics.wealthSeries(db, 1);
  assert.equal(r.series.length, 3);
  assert.equal(r.series[0].key, '2026-01');
  assert.equal(r.series[2].key, '2026-03');
});

t('wealthSeries: range filter slices the series to the requested window', () => {
  const db = seedUser1(makeDb());
  const r = analytics.wealthSeries(db, 1, '2026-02-01', '2026-02-28');
  assert.equal(r.series.length, 1);
  assert.equal(r.series[0].key, '2026-02');
});

// --- realDisposableInRange — REGRESSION RE-TEST for negative-zero ---
t('realDisposableInRange: realistic Q1 2026 numbers', () => {
  const db = seedUser1(makeDb());
  const r = analytics.realDisposableInRange(db, 1, '2026-01-01', '2026-03-31');
  // Income (in, categorized, not Transfers/Investments): realDisposable
  // excludes BOTH transfer categories (cat 5 out, cat 6 in). So the
  // only counted income is Jan payroll (215000) + Mar payroll (220000)
  // = 435000 cents (€4,350). The Feb transfer-in (+30000) is excluded.
  // Expense (out, categorized, not Transfers/Investments): all
  // out-txns except the 2 transfers (cat 5) and 3 investments (cat 4).
  // Remaining: Jan groceries (-8500), Jan restaurant (-4800),
  //            Jan utility (-9200), Feb groceries (-7200),
  //            Feb restaurant (-6500), Mar groceries (-9500),
  //            Mar utility (-8800), Mar restaurant (-5200).
  //   expense = -8500 - 4800 - 9200 - 7200 - 6500 - 9500 - 8800 - 5200 = -59700
  // Expected: i=435000, o=-59700, net=375300
  assert.equal(r.income_cents,  435000);
  assert.equal(r.expense_cents, -59700);
  assert.equal(r.net_cents,      375300);
  assert.equal(r.income_eur,     4350);
  assert.equal(r.expense_eur,     597);
  assert.equal(r.net_eur,         3753);
});

t('realDisposableInRange: uncategorized income is excluded by design', () => {
  const db = seedUser1(makeDb());
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(2, 'u2', 'x');
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, description, category_id)
              VALUES (?, NULL, ?, ?, 'in', 'PAYROLL', 'PAYROLL', NULL)`)
    .run(2, '2026-01-15', 1000000);
  const r2 = analytics.realDisposableInRange(db, 2, '2026-01-01', '2026-03-31');
  assert.equal(r2.income_cents, 0);
  assert.equal(r2.expense_cents, 0);
  assert.equal(r2.net_cents, 0);
});

t('realDisposableInRange: returns +0 (not -0) outside the data range — REGRESSION TEST', () => {
  // The 2026-06-15 09:06 entry first flagged this as low/cosmetic:
  //   realDisposableInRange returns -0 for expense_eur when there
  //   are no out-transactions in the range, because
  //   `toMajor(-(0 || 0)) === toMajor(-0) === -0`.
  // We assert with Object.is to catch the -0 case (assert.equal
  // also catches it because it uses Object.is internally). The
  // bug has no user-visible impact (formatMoney and JSON render
  // -0 identically to +0), but it's a strict-equality artifact.
  // SIXTH straight re-failure of this regression class. Surface
  // as LOW (cosmetic, no user/API impact).
  const db = seedUser1(makeDb());
  const r = analytics.realDisposableInRange(db, 1, '2030-01-01', '2030-12-31');
  assert.equal(r.income_cents, 0);
  assert.equal(r.expense_cents, 0);
  assert.equal(r.net_cents, 0);
  assert.ok(Object.is(r.income_eur, 0),
    `income_eur must be +0 (got ${Object.is(r.income_eur, -0) ? '-0' : r.income_eur})`);
  assert.ok(Object.is(r.expense_eur, 0),
    `expense_eur must be +0 (got ${Object.is(r.expense_eur, -0) ? '-0' : r.expense_eur})`);
  assert.ok(Object.is(r.net_eur, 0),
    `net_eur must be +0 (got ${Object.is(r.net_eur, -0) ? '-0' : r.net_eur})`);
});

t('realDisposableInRange: user 2 with no categories throws/empty rather than crashing', () => {
  const db = makeDb();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(1, 'u1', 'x');
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, description, category_id)
              VALUES (?, NULL, ?, ?, 'out', 'CARD_PAYMENT', 'X', NULL)`)
    .run(1, '2026-01-15', -5000);
  const r = analytics.realDisposableInRange(db, 1, '2026-01-01', '2026-01-31');
  // The uncategorized out-txn is excluded by the design rule
  // (only "categorized, not excluded" rows count).
  assert.equal(r.income_cents, 0);
  assert.equal(r.expense_cents, 0);
});

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const duration = Date.now() - t0;
const result = fail === 0 ? 'PASS' : 'FAIL';
console.log('');
console.log(`VALIDATION ${result} ${pass}/${pass + fail} in ${duration}ms`);

// Source-code SHA-256 (computed at end so it always reflects what ran)
const selfSrc = readFileSync(new URL(import.meta.url).pathname, 'utf8');
const selfSha = createHash('sha256').update(selfSrc).digest('hex');
console.log('SCRIPT_SHA256=' + selfSha);

process.exit(fail === 0 ? 0 : 1);
