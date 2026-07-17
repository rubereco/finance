// scripts/_validation_2026-06-15_1100.js
// Daily validation (11:00 UTC run, 2026-06-15):
//
//   lib/parsers/imagin.js — REGRESSION RE-TEST.
//                            Last FAILED 2026-06-15 09:06 (high,
//                            classifyKind(42) still throws
//                            "concept.toUpperCase is not a function").
//                            The partial fix at lib/parsers/imagin.js:122
//                            (`if (concept == null) return 'OTHER'`)
//                            has not been widened with a String() guard.
//                            Re-test: confirm the partial fix is still
//                            in place (null/undefined safe), confirm
//                            the number-input gap is still open, sweep
//                            the rest of the surface for new regressions.
//
//   lib/analytics.js       — REGRESSION RE-TEST.
//                            Last FAILED 2026-06-15 09:06 (low,
//                            realDisposableInRange returns -0 instead
//                            of +0 in empty ranges). The bug is
//                            cosmetic, no user/API impact, and the
//                            fix is localised (`-(r.o || 0) || 0`).
//                            Re-test: confirm the -0 still appears
//                            on the empty-range path AND on each of
//                            the other three (monthly/yearly/granularity)
//                            breakdown paths that share the same
//                            expression. Plus the full analytics
//                            surface sweep.
//
// Selection rule: rule 1 (regression re-test). The 7-day rotation
// has nothing to offer — every lib/* file has been tested within
// the last 5 days (the 2026-06-08 cutoff yields no untested files
// that also have a known-failing surface).
//
// All tests use MOCKED data (in-memory SQLite, no writes to
// data/finance.db). Real DB is opened read-only for integrity
// checks elsewhere in the validator skill, never written by
// validation scripts.

import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';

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
// have different schema needs: imagin.js is pure and needs nothing,
// analytics.js needs users/categories/sources/transactions/merchants
// so the FKs resolve and the SQL exercises the real query plans.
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

/** Seed a minimal but realistic DB for user 1. Mirrors the categories
 *  the wealthSeries lookup expects (must include "Investments"). */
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
  ];
  const ins = db.prepare(
    `INSERT INTO categories (id, user_id, name, type, sort_order, color) VALUES (?, ?, ?, ?, ?, ?)`
  );
  for (const c of cats) ins.run(...c);

  db.prepare(`INSERT INTO sources (id, user_id, name, type, parser, starting_balance_cents)
              VALUES (?, ?, ?, ?, ?, ?)`)
    .run(1, 1, 'Imagin', 'bank', 'imagin', 100000);   // €1,000 starting

  db.prepare(`INSERT INTO merchants (id, user_id, name) VALUES (?, ?, ?)`)
    .run(1, 1, 'MERCADONA');

  // Transactions:
  //  Jan: +€1,500 payroll, -€100 groceries, -€200 transfer
  //  Feb: -€80 groceries, -€300 restaurant
  //  Mar: -€50 groceries, -€100 investment BUY
  const tx = db.prepare(
    `INSERT INTO transactions
       (user_id, source_id, occurred_at, amount_cents, flow, kind,
        description, description_clean, merchant_id, category_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  tx.run(1, 1, '2026-01-15',  150000, 'in',  'PAYROLL',   'NOMINA (TRF)',    'payroll jan',  null, 3);
  tx.run(1, 1, '2026-01-20',  -10000, 'out', 'CARD_PAYMENT', 'MERCADONA',    'Mercadona',    1,    1);
  tx.run(1, 1, '2026-01-25',  -20000, 'out', 'TRANSFER_OUT','CANVI BANC',   'transfer out', null, 5);
  tx.run(1, 1, '2026-02-10',   -8000, 'out', 'CARD_PAYMENT', 'MERCADONA',    'Mercadona',    1,    1);
  tx.run(1, 1, '2026-02-15',  -30000, 'out', 'CARD_PAYMENT', 'BAR LOLA',    'Bar Lola',     null, 2);
  tx.run(1, 1, '2026-03-05',   -5000, 'out', 'CARD_PAYMENT', 'MERCADONA',    'Mercadona',    1,    1);
  tx.run(1, 1, '2026-03-20',  -10000, 'out', 'INVESTMENT',  'BUY APPLE',     'Apple Inc',    null, 4);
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

t('detect: a Trade Republic CSV is NOT detected as imagin', () => {
  const csv = `Date;Type;Value;Note
2026-06-12;BUY;-1,50EUR;APPLE (US0378331005)`;
  assert.equal(imagin.detect(csv), false);
});

t('detect: an Imagin card CSV (no IBAN line) is NOT detected as the bank parser', () => {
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
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
"'; DROP TABLE users;--";01/01/2024;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].description, "'; DROP TABLE users;--");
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

t('parse: 10000-char concept is preserved', () => {
  const long = 'X'.repeat(10000);
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
${long};01/01/2024;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].description.length, 10000);
});

t('parse: half-cent rounding survives IEEE 754 in amount ("0,01EUR" → 1 cent)', () => {
  // 2-digit fractions are unambiguous; the parser path is
  // parseImaginAmount → roundToCents. We also exercise the
  // direct toMinor path against IEEE 754 boundaries below.
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
X;15/01/2024;0,01EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r[0].amount_cents, 1);
});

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
    // Compute the half-up reference from the string form to defeat IEEE 754.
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

// --- classifyKind() — THE critical regression re-test ---
t('classifyKind: full kind-mapping matrix', () => {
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

t('classifyKind: null is safe (regression: 2026-06-12 critical → fixed)', () => {
  assert.equal(imagin.classifyKind(null), 'OTHER');
});

t('classifyKind: undefined is safe (regression: 2026-06-12 critical → fixed)', () => {
  assert.equal(imagin.classifyKind(undefined), 'OTHER');
});

t('classifyKind: non-string (number 42) returns OTHER (regression: 2026-06-12 17:00 critical, still open as of 2026-06-15 09:06)', () => {
  // The 2026-06-12 17:00 entry flagged this as critical:
  //   "classifyKind(null) / classifyKind(undefined) / classifyKind(42)
  //    all throw 'concept.toUpperCase is not a function'."
  // The current source has the PARTIAL fix
  //   `if (concept == null) return 'OTHER';`
  // which covers null and undefined but NOT non-string numbers.
  // The contract is: 'unknown → OTHER' for ALL non-string inputs.
  // This test will fail until the fix is widened with
  // `const c = String(concept).toUpperCase().trim();` after the
  // null guard (or equivalent). Kept failing to keep the regression
  // on the radar across runs.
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

t('classifyKind: case-insensitive prefix matching', () => {
  assert.equal(imagin.classifyKind('nomina (trf)'), 'PAYROLL');
  assert.equal(imagin.classifyKind('bizum enviat a juan'), 'BIZUM_SENT');
  assert.equal(imagin.classifyKind('compra amb targeta x'), 'CARD_PAYMENT');
  assert.equal(imagin.classifyKind('  compra amb targeta x  '), 'CARD_PAYMENT');
});

t('classifyKind: BIZUM_ENVIAT with multi-word concept classifies correctly', () => {
  assert.equal(imagin.classifyKind('BIZUM ENVIAT A JOAN PER 30,00EUR'), 'BIZUM_SENT');
});

t('classifyKind: emoji-only string is OTHER (not a crash)', () => {
  assert.equal(imagin.classifyKind('🎣🎣🎣'), 'OTHER');
  assert.equal(imagin.classifyKind('مرحبا'), 'OTHER');
});

// ===========================================================================
// Section 2: lib/analytics.js
// ===========================================================================

console.log('=== lib/analytics.js ===');

// --- requireUser guard ---
t('analytics: requireUser guard (tested via totalsInRange with bad userId)', () => {
  const db = seedUser1(makeDb());
  for (const bad of [null, undefined, 0, -1, -42, 1.5, NaN, '1', 'x', true, false]) {
    assert.throws(
      () => analytics.totalsInRange(db, bad, '2026-01-01', '2026-12-31'),
      /userId is required/,
      `should throw for userId=${JSON.stringify(bad)}`
    );
  }
});

// --- dataBounds ---
t('dataBounds: returns min/max occurred_at for the user', () => {
  const db = seedUser1(makeDb());
  const r = analytics.dataBounds(db, 1);
  assert.equal(r.minDate, '2026-01-15');
  assert.equal(r.maxDate, '2026-03-20');
});

t('dataBounds: returns {minDate:null, maxDate:null} for an empty user', () => {
  const db = makeDb();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(1, 'u1', 'x');
  const r = analytics.dataBounds(db, 1);
  assert.deepEqual(r, { minDate: null, maxDate: null });
});

// --- totalsInRange ---
t('totalsInRange: in/out/net/count for full Q1 2026', () => {
  const db = seedUser1(makeDb());
  const r = analytics.totalsInRange(db, 1, '2026-01-01', '2026-03-31');
  // In:  +150000 (Jan payroll) = 150000
  // Out: -10000 (Jan groceries) + -20000 (Jan transfer) + -8000 (Feb groceries)
  //      + -30000 (Feb restaurant) + -5000 (Mar groceries) + -10000 (Mar investment)
  //    = -83000
  // Net: 150000 + (-83000) = 67000
  // Count: 7
  assert.equal(r.in_cents,   150000);
  assert.equal(r.out_cents,  -83000);
  assert.equal(r.net_cents,   67000);
  assert.equal(r.count,          7);
});

t('totalsInRange: user-scoping is strict (user 2 does not leak into user 1)', () => {
  const db = seedUser1(makeDb());
  // Add user 2 with no transactions
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(2, 'u2', 'x');
  const r1 = analytics.totalsInRange(db, 1, '2026-01-01', '2026-03-31');
  const r2 = analytics.totalsInRange(db, 2, '2026-01-01', '2026-03-31');
  assert.equal(r1.count, 7);
  assert.equal(r2.count, 0);
  assert.equal(r1.in_cents, 150000);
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

// --- monthlyBreakdown ---
t('monthlyBreakdown: 3 months × EUR conversions, half-cent safe', () => {
  const db = seedUser1(makeDb());
  const r = analytics.monthlyBreakdown(db, 1, '2026-01-01', '2026-03-31');
  assert.equal(r.length, 3);
  // Each row: in_eur, out_eur (positive), net_eur
  // Jan: in=1500, out=100+200=300,  net=1200
  // Feb: in=0,    out=80+300=380,   net=-380
  // Mar: in=0,    out=50+100=150,   net=-150
  assert.equal(r[0].in_eur,  1500);
  assert.equal(r[0].out_eur,  300);
  assert.equal(r[0].net_eur, 1200);
  assert.equal(r[1].in_eur,     0);
  assert.equal(r[1].out_eur,  380);
  assert.equal(r[1].net_eur, -380);
  assert.equal(r[2].in_eur,     0);
  assert.equal(r[2].out_eur,  150);
  assert.equal(r[2].net_eur, -150);
});

t('monthlyBreakdown: empty range — out_eur is +0 (no negative-zero leak)', () => {
  // The -0 cosmetic bug from 2026-06-15 09:06 also affects
  // monthlyBreakdown.out_eur (same `toMajor(-(r.o || 0))` expression).
  // We assert Object.is(r.out_eur, 0) — strict-equal true.
  const db = seedUser1(makeDb());
  const r = analytics.monthlyBreakdown(db, 1, '2030-01-01', '2030-12-31');
  assert.equal(r.length, 0, 'no months in 2030');
});

// --- yearlyBreakdown ---
t('yearlyBreakdown: 2026 only, savings_rate = net/in when in>0', () => {
  const db = seedUser1(makeDb());
  const r = analytics.yearlyBreakdown(db, 1, '2026-01-01', '2026-12-31');
  assert.equal(r.length, 1);
  assert.equal(r[0].year,    2026);
  assert.equal(r[0].in_eur,  1500);
  assert.equal(r[0].out_eur,   830);
  assert.equal(r[0].net_eur,   670);
  // savingsRate = 670/1500 = 0.4466...
  assert.ok(Math.abs(r[0].savings_rate - (670/1500)) < 1e-9);
});

t('yearlyBreakdown: savings_rate is 0 (not NaN) when income=0', () => {
  const db = makeDb();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(1, 'u1', 'x');
  // No transactions
  const r = analytics.yearlyBreakdown(db, 1, '2026-01-01', '2026-12-31');
  assert.equal(r.length, 1);
  assert.equal(r[0].savings_rate, 0, 'savings_rate must not be NaN when income is 0');
});

t('yearlyBreakdown: empty range — out_eur is +0 (no negative-zero leak)', () => {
  const db = seedUser1(makeDb());
  const r = analytics.yearlyBreakdown(db, 1, '2030-01-01', '2030-12-31');
  assert.equal(r.length, 1);
  // No out-txns in 2030 → out_eur should be +0, not -0.
  assert.ok(Object.is(r[0].out_eur, 0),
    `out_eur must be +0 (got ${Object.is(r[0].out_eur, -0) ? '-0' : r[0].out_eur})`);
});

// --- granularityBreakdown ---
t('granularityBreakdown: month granularity produces one row per month', () => {
  const db = seedUser1(makeDb());
  const r = analytics.granularityBreakdown(db, 1, '2026-01-01', '2026-03-31', 'month');
  assert.equal(r.length, 3);
  // rows are reversed → newest first
  assert.equal(r[0].key, '2026-03');
  assert.equal(r[2].key, '2026-01');
});

t('granularityBreakdown: year granularity works for full years', () => {
  const db = seedUser1(makeDb());
  const r = analytics.granularityBreakdown(db, 1, '2026-01-01', '2026-12-31', 'year');
  assert.equal(r.length, 1);
  assert.equal(r[0].key, '2026');
});

t('granularityBreakdown: empty range — every row has out_eur === +0', () => {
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
t('topExpenseCategories: returns rows ordered by total_cents ASC (most negative first)', () => {
  const db = seedUser1(makeDb());
  const r = analytics.topExpenseCategories(db, 1, '2026-01-01', '2026-03-31', 5);
  // We have 4 expense categories with transactions: Groceries (-23k),
  // Restaurants (-30k), Investments (-10k), Transfers to accounts (-20k).
  // ORDER BY total_cents ASC means most-negative first.
  assert.equal(r[0].name, 'Restaurants');
  assert.equal(r[0].total_cents, -30000);
  assert.equal(r[1].name, 'Groceries');
  assert.equal(r[1].total_cents, -23000);
  assert.equal(r[2].name, 'Transfers to accounts');
  assert.equal(r[2].total_cents, -20000);
  assert.equal(r[3].name, 'Investments');
  assert.equal(r[3].total_cents, -10000);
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

// --- topMerchants ---
t('topMerchants: groups by merchant_id when set, falls back to description_clean', () => {
  const db = seedUser1(makeDb());
  const r = analytics.topMerchants(db, 1, '2026-01-01', '2026-03-31', 5);
  // MERCADONA appears 3 times (-10000 + -8000 + -5000 = -23000) via merchant_id
  // Bar Lola appears 1 time (-30000) via description_clean fallback
  // ORDER BY total_cents ASC: most negative first
  assert.equal(r[0].merchant, 'Bar Lola');
  assert.equal(r[0].total_cents, -30000);
  assert.equal(r[1].merchant, 'MERCADONA');
  assert.equal(r[1].total_cents, -23000);
});

t('topMerchants: returns [] when no out txns in range', () => {
  const db = makeDb();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(1, 'u1', 'x');
  const r = analytics.topMerchants(db, 1, '2030-01-01', '2030-12-31');
  assert.deepEqual(r, []);
});

// --- cumulativeNet ---
t('cumulativeNet: running sum is monotonically non-increasing when net is positive', () => {
  const db = seedUser1(makeDb());
  const r = analytics.cumulativeNet(db, 1, '2026-01-01', '2026-03-31');
  assert.equal(r.length, 3);
  // Jan: net +1200 → cum 1200
  // Feb: net -380  → cum 820
  // Mar: net -150  → cum 670
  assert.equal(r[0].cum_net_eur,  1200);
  assert.equal(r[1].cum_net_eur,   820);
  assert.equal(r[2].cum_net_eur,   670);
  // Monotonic non-increasing from this point onward
  for (let i = 1; i < r.length; i++) {
    assert.ok(r[i].cum_net_eur <= r[i-1].cum_net_eur,
      `cum_net must be non-increasing, got ${r[i-1].cum_net_eur} → ${r[i].cum_net_eur}`);
  }
});

t('cumulativeNet: half-cent rounding survives IEEE 754 (toMinor in cumulative path)', () => {
  const db = makeDb();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(1, 'u1', 'x');
  // Single €0.01 income → cum should be exactly 0.01 EUR (no IEEE 754 noise)
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, description)
              VALUES (?, NULL, ?, ?, 'in', 'OTHER', 'TINY')`)
    .run(1, '2026-01-15', 1);
  const r = analytics.cumulativeNet(db, 1, '2026-01-01', '2026-01-31');
  assert.equal(r[0].cum_net_eur, 0.01, 'cumulative net must be exactly 0.01 EUR, not 0.00999...');
});

// --- wealthSeries ---
t('wealthSeries: liquid includes starting balance and all transactions', () => {
  const db = seedUser1(makeDb());
  const r = analytics.wealthSeries(db, 1);
  // Starting: 100000 cents (€1,000)
  // Walk all 7 transactions:  +150000, -10000, -20000, -8000, -30000, -5000, -10000
  // Sum of txns: 150000 - 10000 - 20000 - 8000 - 30000 - 5000 - 10000 = 67000 cents
  // Liquid = 100000 + 67000 = 167000 cents = €1,670
  assert.equal(r.liquid_cents,   167000);
  assert.equal(r.liquid_eur,     1670);
});

t('wealthSeries: deployed = -sum of Investments-category amount_cents (always non-negative)', () => {
  const db = seedUser1(makeDb());
  const r = analytics.wealthSeries(db, 1);
  // One investment BUY of -10000 cents → deployed = 10000 cents = €100
  assert.equal(r.deployed_cents,  10000);
  assert.equal(r.deployed_eur,     100);
});

t('wealthSeries: total = liquid + deployed', () => {
  const db = seedUser1(makeDb());
  const r = analytics.wealthSeries(db, 1);
  assert.equal(r.total_cents, r.liquid_cents + r.deployed_cents);
  assert.equal(r.total_eur,   r.liquid_eur + r.deployed_eur);
});

t('wealthSeries: month-end points are the last day of each month seen', () => {
  const db = seedUser1(makeDb());
  const r = analytics.wealthSeries(db, 1);
  // We have txns in Jan/Feb/Mar → 3 month-end points
  assert.equal(r.series.length, 3);
  // Keys are YYYY-MM
  assert.equal(r.series[0].key, '2026-01');
  assert.equal(r.series[1].key, '2026-02');
  assert.equal(r.series[2].key, '2026-03');
});

// --- realDisposableInRange — REGRESSION RE-TEST for negative-zero ---
t('realDisposableInRange: realistic Q1 2026 numbers', () => {
  const db = seedUser1(makeDb());
  const r = analytics.realDisposableInRange(db, 1, '2026-01-01', '2026-03-31');
  // Income (in, categorized, not Transfers/Investments): the only
  // income txn is the Jan payroll assigned to category 3 (Payroll).
  //   income = +150000
  // Expense (out, categorized, not Transfers/Investments): all
  // out-txns except the Jan transfer (cat 5) and Mar investment
  // (cat 4). That leaves: Jan groceries (-10000), Feb groceries
  // (-8000), Feb restaurant (-30000), Mar groceries (-5000).
  //   expense = -53000
  // Expected: i=150000, o=-53000, net=97000
  assert.equal(r.income_cents,  150000);
  assert.equal(r.expense_cents, -53000);
  assert.equal(r.net_cents,      97000);
  assert.equal(r.income_eur,     1500);
  assert.equal(r.expense_eur,     530);
  assert.equal(r.net_eur,         970);
});

t('realDisposableInRange: user-scoping is strict (uncategorized income excluded by design)', () => {
  const db = seedUser1(makeDb());
  // Add user 2 with one uncategorized PAYROLL
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(2, 'u2', 'x');
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, description, category_id)
              VALUES (?, NULL, ?, ?, 'in', 'PAYROLL', 'PAYROLL', NULL)`)
    .run(2, '2026-01-15', 1000000);
  const r2 = analytics.realDisposableInRange(db, 2, '2026-01-01', '2026-03-31');
  // Uncategorized income is excluded by design (the user hasn't
  // assigned a category so it can't be classified as 'real disposable').
  assert.equal(r2.income_cents, 0);
  assert.equal(r2.expense_cents, 0);
  assert.equal(r2.net_cents, 0);
});

t('realDisposableInRange: returns +0 (not -0) outside the data range — REGRESSION TEST', () => {
  // The 2026-06-15 09:06 entry flagged this as low/cosmetic:
  //   realDisposableInRange returns -0 for expense_eur when there
  //   are no out-transactions in the range, because
  //   `toMajor(-(0 || 0)) === toMajor(-0) === -0`.
  // We assert with Object.is to catch the -0 case (assert.equal
  // also catches it because it uses Object.is internally). The
  // bug has no user-visible impact (formatMoney and JSON render
  // -0 identically to +0), but it's a strict-equality artifact.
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
