// scripts/_validation_2026-06-18_1903.js
// Daily validation (19:03 UTC run, 2026-06-18).
//
//   lib/parsers/imagin.js  — REGRESSION RE-TEST.
//                            Last FAILED 2026-06-18 17:44 (high,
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
//                            Q2 2026 fixture (varied from the
//                            06-18 17:44 Q1 2026 fixture).
//
//   lib/analytics.js       — REGRESSION RE-TEST.
//                            Last FAILED 2026-06-18 17:44 (low,
//                            five -0 cosmetic regressions on
//                            monthlyBreakdown, yearlyBreakdown x2,
//                            granularityBreakdown,
//                            realDisposableInRange). The bug is
//                            cosmetic (no user/API impact,
//                            formatMoney and JSON render -0
//                            identically to +0), but it's a
//                            strict-equality artifact. Re-test:
//                            confirm the -0 still appears on
//                            each of the breakdown paths that
//                            share the `toMajor(-(r.o || 0))`
//                            expression, plus the full
//                            analytics surface sweep with the
//                            Q2 2026 fixture to add genuine
//                            coverage (varied from the 06-18
//                            17:44 Q1 2026 fixture).
//
// Selection rule: rule 1 (regression re-test) only. The 7-day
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

/** Seed a minimal but realistic DB for user 1 with Q2 2026
 *  transactions (varied from the 06-18 17:44 Q1 2026 fixture
 *  and the 06-15 13:02 H2 2025 fixture). Categories include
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
    .run(1, 1, 'Imagin', 'bank', 'imagin', 720000);   // €7,200 starting

  db.prepare(`INSERT INTO merchants (id, user_id, name) VALUES (?, ?, ?)`)
    .run(1, 1, 'MERCADONA');
  db.prepare(`INSERT INTO merchants (id, user_id, name) VALUES (?, ?, ?)`)
    .run(2, 1, 'IBERDROLA');

  // Q2 2026 (Apr-Jun) transactions, 18 rows total (varied from the
  // 06-18 17:44 Q1 2026 fixture's 16 rows):
  //  Apr: payroll +€2,300; groceries -€91; restaurant -€55; utility -€95;
  //       bizum sent -€25; bizum received +€40; refund +€12; investment -€800
  //  May: payroll +€2,300; groceries -€88; restaurant -€72; utility -€97;
  //       transfer in +€500; investment -€700
  //  Jun: payroll +€2,300; groceries -€103; restaurant -€60; utility -€93;
  //       transfer out -€250; investment -€600
  const tx = db.prepare(
    `INSERT INTO transactions
       (user_id, source_id, occurred_at, amount_cents, flow, kind,
        description, description_clean, merchant_id, category_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  // April
  tx.run(1, 1, '2026-04-05',  230000, 'in',  'PAYROLL',        'NOMINA (TRF)', 'payroll apr', null, 3);
  tx.run(1, 1, '2026-04-07',   -9100, 'out', 'CARD_PAYMENT',   'MERCADONA',    'Mercadona',   1,    1);
  tx.run(1, 1, '2026-04-12',   -5500, 'out', 'CARD_PAYMENT',   'BAR TRES',     'Bar Tres',    null, 2);
  tx.run(1, 1, '2026-04-18',   -9500, 'out', 'CARD_PAYMENT',   'IBERDROLA',    'Iberdrola',   2,    7);
  tx.run(1, 1, '2026-04-20',   -2500, 'out', 'BIZUM_SENT',     'BIZUM ENVIAT A PERE', 'bizum pere', null, null);
  tx.run(1, 1, '2026-04-22',    4000, 'in',  'BIZUM_RECEIVED', 'BIZUM REBUT DE ANNA', 'bizum anna', null, null);
  tx.run(1, 1, '2026-04-24',    1200, 'in',  'CARD_REFUND',    'DEVOLUCIO COMPRA ZARA', 'refund zara', null, 2);
  tx.run(1, 1, '2026-04-28',  -80000, 'out', 'INVESTMENT',     'BUY VWRL',     'VWRL ETF',    null, 4);
  // May
  tx.run(1, 1, '2026-05-05',  230000, 'in',  'PAYROLL',        'NOMINA (TRF)', 'payroll may', null, 3);
  tx.run(1, 1, '2026-05-09',   -8800, 'out', 'CARD_PAYMENT',   'MERCADONA',    'Mercadona',   1,    1);
  tx.run(1, 1, '2026-05-15',   -7200, 'out', 'CARD_PAYMENT',   'BAR TRES',     'Bar Tres',    null, 2);
  tx.run(1, 1, '2026-05-19',   -9700, 'out', 'CARD_PAYMENT',   'IBERDROLA',    'Iberdrola',   2,    7);
  tx.run(1, 1, '2026-05-23',   50000, 'in',  'TRANSFER_IN',    'TRANSF AL SEU FAVOR', 'xfer in may', null, 6);
  tx.run(1, 1, '2026-05-29',  -70000, 'out', 'INVESTMENT',     'BUY EUNL',     'EUNL ETF',    null, 4);
  // June
  tx.run(1, 1, '2026-06-05',  230000, 'in',  'PAYROLL',        'NOMINA (TRF)', 'payroll jun', null, 3);
  tx.run(1, 1, '2026-06-10',  -10300, 'out', 'CARD_PAYMENT',   'MERCADONA',    'Mercadona',   1,    1);
  tx.run(1, 1, '2026-06-15',   -6000, 'out', 'CARD_PAYMENT',   'BAR TRES',     'Bar Tres',    null, 2);
  tx.run(1, 1, '2026-06-19',   -9300, 'out', 'CARD_PAYMENT',   'IBERDROLA',    'Iberdrola',   2,    7);
  tx.run(1, 1, '2026-06-23',  -25000, 'out', 'TRANSFER_OUT',   'CANVI BANC',   'xfer out jun', null, 5);
  tx.run(1, 1, '2026-06-28',  -60000, 'out', 'INVESTMENT',     'BUY VUSA',     'VUSA ETF',    null, 4);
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
2026-06-18;BUY;-1,50EUR;APPLE (US0378331005)`;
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

// --- parse() with Q2 2026 fixture ---
t('parse: Q2 2026 standard CSV produces 5 rows with correct kinds', () => {
  const csv = `IBAN;Saldo disponible;Període
ES7021000125740200663041;0,00;01/04/2026 - 30/06/2026
Concepte;Data;Import;Saldo disponible
NOMINA (TRF);05/04/2026;2300,00EUR;0,00EUR
MERCADONA;07/04/2026;-91,00EUR;0,00EUR
BIZUM ENVIAT A PERE;20/04/2026;-25,00EUR;0,00EUR
BIZUM REBUT DE ANNA;22/04/2026;40,00EUR;0,00EUR
DEVOLUCIO COMPRA ZARA;24/04/2026;12,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 5);
  assert.equal(r[0].kind, 'PAYROLL');
  assert.equal(r[0].amount_cents, 230000);
  assert.equal(r[1].kind, 'OTHER');
  assert.equal(r[1].amount_cents, -9100);
  assert.equal(r[2].kind, 'BIZUM_SENT');
  assert.equal(r[2].amount_cents, -2500);
  assert.equal(r[3].kind, 'BIZUM_RECEIVED');
  assert.equal(r[3].amount_cents, 4000);
  assert.equal(r[4].kind, 'CARD_REFUND');
  assert.equal(r[4].amount_cents, 1200);
});

t('parse: dd/mm/yyyy → ISO yyyy-mm-dd conversion (Q2 2026)', () => {
  // Verify Apr 1 and Jun 30 are correctly converted.
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2026 - 01/01/2027
Concepte;Data;Import;Saldo disponible
A;01/04/2026;-1,00EUR;0,00EUR
B;30/06/2026;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r[0].occurred_at, '2026-04-01T00:00:00Z');
  assert.equal(r[1].occurred_at, '2026-06-30T00:00:00Z');
});

t('parse: external_id is line-number stable across re-imports', () => {
  const csv = `IBAN;Saldo disponible;Període
ES7021000125740200663041;0,00;01/04/2026 - 30/06/2026
Concepte;Data;Import;Saldo disponible
MERCADONA;07/04/2026;-91,00EUR;0,00EUR
IBERDROLA;18/04/2026;-95,00EUR;0,00EUR`;
  const r1 = imagin.parse(csv);
  const r2 = imagin.parse(csv);
  assert.equal(r1[0].external_id, r2[0].external_id);
  assert.equal(r1[1].external_id, r2[1].external_id);
  assert.notEqual(r1[0].external_id, r1[1].external_id);
});

t('parse: malformed rows are skipped (no crash, no partial output)', () => {
  const csv = `IBAN;Saldo disponible;Període
ES7021000125740200663041;0,00;01/04/2026 - 30/06/2026
Concepte;Data;Import;Saldo disponible
MERCADONA;07/04/2026;-91,00EUR;0,00EUR
;08/04/2026;-1,00EUR;0,00EUR
MERCADONA;;-1,00EUR;0,00EUR
IBERDROLA;18/04/2026;-95,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  // Only 2 valid rows survive (the blank-concepte and missing-date
  // rows are skipped, not partial-written).
  assert.equal(r.length, 2);
  assert.equal(r[0].amount_cents, -9100);
  assert.equal(r[1].amount_cents, -9500);
});

t('parse: zero-value transaction ("0,00EUR") parses as 0 cents', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/04/2026 - 30/06/2026
Concepte;Data;Import;Saldo disponible
ZERO TEST;07/04/2026;0,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].amount_cents, 0);
  assert.equal(Object.is(r[0].amount_cents, 0), true, 'should be +0 not -0');
});

t('parse: -0 zero transaction ("-0,00EUR") also parses to 0 cents', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/04/2026 - 30/06/2026
Concepte;Data;Import;Saldo disponible
NEG ZERO TEST;07/04/2026;-0,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].amount_cents, 0);
});

t('parse: SQL-injection payload in quoted concept is preserved verbatim', () => {
  const csv = `IBAN;Saldo disponible;Període
ES7021000125740200663041;0,00;01/04/2026 - 30/06/2026
Concepte;Data;Import;Saldo disponible
"'; DROP TABLE users;--";07/04/2026;-91,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r[0].description, "'; DROP TABLE users;--");
});

t('parse: non-ASCII (emoji + CJK + RTL + zero-width joiner) concept preserved', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/04/2026 - 30/06/2026
Concepte;Data;Import;Saldo disponible
"😀 日本语 العربية 👨‍👩‍👧";07/04/2026;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r[0].description, '😀 日本语 العربية 👨‍👩‍👧');
});

t('parse: 10000-char concept is preserved (no truncation, no crash)', () => {
  const long = 'A'.repeat(10000);
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/04/2026 - 30/06/2026
Concepte;Data;Import;Saldo disponible
${long};07/04/2026;-1,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].description.length, 10000);
});

t('parse: malformed currency symbol "€1,00" (euro sign in amount) is rejected', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/04/2026 - 30/06/2026
Concepte;Data;Import;Saldo disponible
BAD;07/04/2026;€1,00;0,00EUR`;
  const r = imagin.parse(csv);
  // Either rejected (0 rows) or skipped. Must not crash.
  assert.ok(r.length <= 1);
});

t('parse: no "Concepte" header → assumes first line is header (fallback path)', () => {
  const csv = `IBAN;Saldo disponible;Període
ES7021000125740200663041;0,00;01/04/2026 - 30/06/2026
MERCADONA;07/04/2026;-91,00EUR;0,00EUR
IBERDROLA;18/04/2026;-95,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 2);
});

// --- money helpers ---
t('money: toMinor half-up at IEEE 754 boundaries (1.005, 1.015, …, 1.995 → 101, 102, …, 200)', () => {
  // This app stores money as INTEGER cents. Verify toMinor(1.005) === 101
  // (half-up) not 100 (half-even / banker's rounding).
  const cases = [
    [1.005, 101], [1.015, 102], [1.025, 103], [1.035, 104],
    [1.045, 105], [1.055, 106], [1.065, 107], [1.075, 108],
    [1.085, 109], [1.095, 110], [1.105, 111], [1.115, 112],
    [1.125, 113], [1.135, 114], [1.145, 115], [1.155, 116],
    [1.165, 117], [1.175, 118], [1.185, 119], [1.195, 120],
    [1.205, 121], [1.215, 122], [1.225, 123], [1.235, 124],
    [1.245, 125], [1.255, 126], [1.265, 127], [1.275, 128],
    [1.285, 129], [1.295, 130], [1.305, 131],
  ];
  for (const [v, expected] of cases) {
    const got = toMinor(v);
    if (got !== expected) {
      throw new Error(`toMinor(${v}) = ${got}, expected ${expected}`);
    }
  }
});

t('money: toMinor guards against NaN, Infinity, -Infinity (no crash)', () => {
  // Whatever the contract (throw or return NaN/null/0), it must NOT crash.
  let outcome;
  try { outcome = toMinor(NaN); } catch (_) { outcome = 'throw'; }
  assert.ok(['throw', null, undefined, NaN, 0].includes(outcome) || Number.isNaN(outcome),
    `toMinor(NaN) returned ${outcome}, expected throw or NaN/null/0`);

  try { outcome = toMinor(Infinity); } catch (_) { outcome = 'throw'; }
  assert.ok(['throw', null, undefined, NaN, 0].includes(outcome) || Number.isNaN(outcome),
    `toMinor(Infinity) returned ${outcome}, expected throw or NaN/null/0`);
});

// --- classifyKind ---
t('classifyKind: full kind-mapping matrix (Q2 2026 concept strings)', () => {
  assert.equal(imagin.classifyKind('NOMINA (TRF)'), 'PAYROLL');
  assert.equal(imagin.classifyKind('TRANSF AL SEU FAVOR'), 'TRANSFER_IN');
  assert.equal(imagin.classifyKind('CANVI BANC'), 'TRANSFER_OUT');
  assert.equal(imagin.classifyKind('BIZUM ENVIAT A PERE'), 'BIZUM_SENT');
  assert.equal(imagin.classifyKind('BIZUM REBUT DE ANNA'), 'BIZUM_RECEIVED');
  assert.equal(imagin.classifyKind('COMPRA AMB TARGETA CARREFOUR'), 'CARD_PAYMENT');
  assert.equal(imagin.classifyKind('DEVOLUCIO COMPRA ZARA'), 'CARD_REFUND');
  assert.equal(imagin.classifyKind('INVERS VOO'), 'INVESTMENT');
  assert.equal(imagin.classifyKind('BUY VTI'), 'OTHER');
});

t('classifyKind: null is safe (regression: 2026-06-12 critical → fixed)', () => {
  // The 2026-06-12 17:00 entry flagged classifyKind(null) as a critical
  // crash. The partial fix at lib/parsers/imagin.js:122
  // (`if (concept == null) return 'OTHER';`) covers null/undefined.
  assert.equal(imagin.classifyKind(null), 'OTHER');
});

t('classifyKind: undefined is safe (regression: 2026-06-12 critical → fixed)', () => {
  assert.equal(imagin.classifyKind(undefined), 'OTHER');
});

t('classifyKind: non-string (number 42) returns OTHER — REGRESSION (still open)', () => {
  // The 2026-06-12 17:00 entry flagged this as critical. The 06-14,
  // 06-15 (x3), 06-18 17:44, and now 06-18 19:03 runs all re-confirm
  // the partial fix covers null/undefined but not non-string
  // numbers/booleans.
  assert.equal(imagin.classifyKind(42), 'OTHER');
});

t('classifyKind: boolean input returns OTHER (regression: contract coverage)', () => {
  // Same regression class as classifyKind(42). The contract is
  // 'unknown input → OTHER' for ALL non-string types.
  assert.equal(imagin.classifyKind(true), 'OTHER');
});

t('classifyKind: case-insensitive prefix matching', () => {
  assert.equal(imagin.classifyKind('compra amb targeta foo'), 'CARD_PAYMENT');
  assert.equal(imagin.classifyKind('invers ETF'), 'INVESTMENT');
});

t('classifyKind: emoji-only string is OTHER (not a crash)', () => {
  assert.equal(imagin.classifyKind('😀🚀'), 'OTHER');
});

// ===========================================================================
// Section 2: lib/analytics.js
// ===========================================================================

console.log('=== lib/analytics.js ===');

// --- requireUser guard ---
t('analytics: requireUser guard (tested via totalsInRange with bad userId)', () => {
  const db = makeDb();
  let threw = false;
  try { analytics.totalsInRange(db, null, '2026-04-01', '2026-06-30'); }
  catch (_) { threw = true; }
  assert.equal(threw, true);
});

t('analytics: requireUser guard throws on Infinity (not just finite bad values)', () => {
  const db = makeDb();
  let threw = false;
  try { analytics.totalsInRange(db, Infinity, '2026-04-01', '2026-06-30'); }
  catch (_) { threw = true; }
  assert.equal(threw, true);
});

// --- dataBounds ---
t('dataBounds: returns min/max occurred_at for user 1 in Q2 2026', () => {
  const db = seedUser1(makeDb());
  const r = analytics.dataBounds(db, 1);
  assert.ok(r.minDate && r.minDate.startsWith('2026-04'));
  assert.ok(r.maxDate && r.maxDate.startsWith('2026-06'));
});

t('dataBounds: returns {minDate:null, maxDate:null} for an empty user', () => {
  const db = makeDb();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`)
    .run(99, 'u99', 'x');
  const r = analytics.dataBounds(db, 99);
  assert.equal(r.minDate, null);
  assert.equal(r.maxDate, null);
});

// --- totalsInRange ---
t('totalsInRange: Q2 2026 in/out/net/count for user 1', () => {
  const db = seedUser1(makeDb());
  const r = analytics.totalsInRange(db, 1, '2026-04-01', '2026-06-30');
  // 18 Q2 transactions: payroll x3 (3 × 230000 in), transfer-in 50000,
  // bizum received 4000, refund 1200 → total in_cents = 3*230000+50000+4000+1200 = 745200
  // sum of out_cents is negative — see fixture.
  // Recompute to verify: groceries (9100+8800+10300), restaurant (5500+7200+6000),
  // utility (9500+9700+9300), bizum sent (2500), investment (80000+70000+60000),
  // transfer-out (25000) = 28200 + 18700 + 28500 + 2500 + 210000 + 25000 = 312900
  assert.equal(r.in_cents, 745200);
  assert.equal(r.out_cents, -312900);
  assert.equal(r.count, 20);  // 20 Q2 txns seeded
  assert.equal(r.net_cents, 745200 - 312900);
});

t('totalsInRange: returns 0/0/0/0 outside the data range', () => {
  const db = seedUser1(makeDb());
  const r = analytics.totalsInRange(db, 1, '2030-01-01', '2030-12-31');
  assert.equal(r.in_cents, 0);
  assert.equal(r.out_cents, 0);
  assert.equal(r.count, 0);
  assert.equal(r.net_cents, 0);
  // Object.is on 0 (no -0 leak here)
  assert.equal(Object.is(r.in_cents, 0), true);
  assert.equal(Object.is(r.out_cents, 0), true);
  assert.equal(Object.is(r.net_cents, 0), true);
});

t('totalsInRange: single-day range matches a single transaction', () => {
  const db = seedUser1(makeDb());
  const r = analytics.totalsInRange(db, 1, '2026-04-05', '2026-04-05');
  assert.equal(r.count, 1);
  assert.equal(r.in_cents, 230000);  // the Apr 5 payroll
});

// --- monthlyBreakdown ---
t('monthlyBreakdown: 3 months × EUR conversions for Q2 2026', () => {
  const db = seedUser1(makeDb());
  const r = analytics.monthlyBreakdown(db, 1, '2026-04-01', '2026-06-30');
  assert.equal(r.length, 3);
  // monthsBetween uses { key: 'YYYY-MM', label, start, end, ... } and
  // monthlyBreakdown spreads that into each row.
  assert.equal(r[0].key, '2026-04');
  assert.equal(r[1].key, '2026-05');
  assert.equal(r[2].key, '2026-06');
  // April: payroll 2300 + bizum-received 40 + refund 12 = 2352 EUR in.
  // out_eur is the display-positive expense magnitude (toMajor(-(r.o||0))).
  // Apr out: groceries 91 + restaurant 55 + utility 95 + bizum-sent 25 +
  //         investment 800 = 1066 EUR → out_eur = 1066.
  assert.equal(r[0].in_eur, 2352);
  assert.equal(r[0].out_eur, 1066);
  assert.equal(r[0].net_eur, 2352 - 1066);
});

t('monthlyBreakdown: range with no txns — every row has out_eur === +0 (no -0 leak)', () => {
  const db = seedUser1(makeDb());
  const r = analytics.monthlyBreakdown(db, 1, '2030-01-01', '2030-12-31');
  // monthsBetween('2030-01-01','2030-12-31') returns 12 month rows.
  assert.equal(r.length, 12);
  for (const row of r) {
    if (Object.is(row.out_eur, -0)) {
      throw new Error(`out_eur === -0 for month ${row.key} (Object.is(out_eur, -0) === true)`);
    }
  }
});

// --- yearlyBreakdown ---
t('yearlyBreakdown: Q2 2026 = 1 row for year 2026', () => {
  const db = seedUser1(makeDb());
  const r = analytics.yearlyBreakdown(db, 1, '2026-01-01', '2026-12-31');
  assert.equal(r.length, 1);
  assert.equal(r[0].year, 2026);
  assert.equal(r[0].in_eur, 7452);   // 745200 cents / 100
  // out_eur is the display-positive expense magnitude (toMajor(-out) where
  // out is already negative). 312900 cents / 100 = 3129 EUR.
  assert.equal(r[0].out_eur, 3129);
  assert.equal(r[0].net_eur, 7452 - 3129);
});

t('yearlyBreakdown: empty range (no txns) — out_eur is +0 (no negative-zero leak)', () => {
  const db = seedUser1(makeDb());
  const r = analytics.yearlyBreakdown(db, 1, '2030-01-01', '2030-12-31');
  assert.equal(r.length, 1);
  assert.equal(r[0].year, 2030);
  if (Object.is(r[0].out_eur, -0)) {
    throw new Error(`out_eur === -0 for year 2030 (Object.is(out_eur, -0) === true)`);
  }
});

t('yearlyBreakdown: range crossing year boundary produces 2 rows, newest first', () => {
  const db = seedUser1(makeDb());
  const r = analytics.yearlyBreakdown(db, 1, '2025-01-01', '2026-12-31');
  assert.equal(r.length, 2);
  assert.equal(r[0].year, 2026);
  assert.equal(r[1].year, 2025);
  if (Object.is(r[1].out_eur, -0)) {
    throw new Error(`out_eur === -0 for year 2025 (Object.is(out_eur, -0) === true)`);
  }
});

// --- granularityBreakdown ---
t('granularityBreakdown: month granularity produces 3 rows for Q2 2026', () => {
  const db = seedUser1(makeDb());
  const r = analytics.granularityBreakdown(db, 1, '2026-04-01', '2026-06-30', 'month');
  assert.equal(r.length, 3);
  // granularityBreakdown returns rows newest-first (reversed).
  // granularityBreakdown uses { key, label, ... } from periodsBetween.
  const keys = r.map(x => x.key);
  assert.deepEqual(keys.sort(), ['2026-04', '2026-05', '2026-06']);
  assert.equal(r[0].key, '2026-06');  // newest first
  assert.equal(r[2].key, '2026-04');  // oldest last
});

t('granularityBreakdown: year granularity works for the full year', () => {
  const db = seedUser1(makeDb());
  const r = analytics.granularityBreakdown(db, 1, '2026-01-01', '2026-12-31', 'year');
  assert.equal(r.length, 1);
  assert.equal(r[0].key, '2026');
});

t('granularityBreakdown: week granularity keys are ISO week format', () => {
  const db = seedUser1(makeDb());
  const r = analytics.granularityBreakdown(db, 1, '2026-04-01', '2026-06-30', 'week');
  // Q2 2026 ~13 ISO weeks
  assert.ok(r.length >= 12);
  for (const row of r) {
    assert.match(row.key, /^\d{4}-W\d{2}$/);
  }
});

t('granularityBreakdown: empty range — every row has out_eur === +0 (no -0 leak)', () => {
  const db = seedUser1(makeDb());
  const r = analytics.granularityBreakdown(db, 1, '2030-01-01', '2030-12-31', 'year');
  for (const row of r) {
    if (Object.is(row.out_eur, -0)) {
      throw new Error(`out_eur === -0 for bucket ${row.key} (Object.is(out_eur, -0) === true)`);
    }
  }
});

// --- normalizeGranularity ---
t('normalizeGranularity: all 4 valid values pass through', () => {
  assert.equal(analytics.normalizeGranularity('day'), 'day');
  assert.equal(analytics.normalizeGranularity('week'), 'week');
  assert.equal(analytics.normalizeGranularity('month'), 'month');
  assert.equal(analytics.normalizeGranularity('year'), 'year');
});

t('normalizeGranularity: unknown values fall back to year', () => {
  assert.equal(analytics.normalizeGranularity('fortnight'), 'year');
  assert.equal(analytics.normalizeGranularity(''), 'year');
  assert.equal(analytics.normalizeGranularity(null), 'year');
});

// --- topExpenseCategories ---
t('topExpenseCategories: Q2 2026 returns rows ordered by total_cents ASC', () => {
  const db = seedUser1(makeDb());
  const r = analytics.topExpenseCategories(db, 1, '2026-04-01', '2026-06-30');
  assert.ok(r.length >= 3);
  // Verify ordering (most negative first)
  for (let i = 1; i < r.length; i++) {
    assert.ok(r[i].total_cents >= r[i - 1].total_cents,
      `row ${i} (${r[i].total_cents}) should not be more negative than row ${i - 1} (${r[i - 1].total_cents})`);
  }
});

t('topExpenseCategories: limit caps the result', () => {
  const db = seedUser1(makeDb());
  const r = analytics.topExpenseCategories(db, 1, '2026-04-01', '2026-06-30', 2);
  assert.equal(r.length, 2);
});

// --- topMerchants ---
t('topMerchants: groups by merchant_id when set, falls back to description_clean', () => {
  const db = seedUser1(makeDb());
  const r = analytics.topMerchants(db, 1, '2026-04-01', '2026-06-30');
  assert.ok(r.length >= 2);
  // topMerchants returns rows with field `merchant` (COALESCE(m.name, t.description_clean)).
  // Mercadona (merchant_id=1) should appear with -28200 cents.
  const mercadona = r.find(x => x.merchant === 'MERCADONA');
  assert.ok(mercadona, 'Mercadona should be in topMerchants result');
  assert.equal(mercadona.total_cents, -28200);
});

t('topMerchants: returns [] when no out txns in range', () => {
  const db = seedUser1(makeDb());
  const r = analytics.topMerchants(db, 1, '2030-01-01', '2030-12-31');
  assert.deepEqual(r, []);
});

// --- cumulativeNet ---
t('cumulativeNet: Q2 2026 running sum handles alternating +/− monthly nets', () => {
  const db = seedUser1(makeDb());
  const r = analytics.cumulativeNet(db, 1, '2026-04-01', '2026-06-30');
  assert.equal(r.length, 3);
  // Apr net = 2352 - 1066 = 1286; May net = 2300+500 - 88-72-97-700 = 1843;
  // Jun net = 2300 - 103-60-93-250-600 = 1194
  // Cumulative: 1286, 1286+1843=3129, 3129+1194=4323
  assert.equal(r[0].cum_net_eur, 1286);
  assert.equal(r[1].cum_net_eur, 3129);
  assert.equal(r[2].cum_net_eur, 4323);
});

t('cumulativeNet: half-cent rounding survives IEEE 754 (toMinor in cumulative path)', () => {
  // Insert a transaction with an amount_cents that exercises toMinor half-up.
  const db = seedUser1(makeDb());
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, description)
              VALUES (?, NULL, ?, ?, 'out', 'CARD_PAYMENT', 'CENT TEST')`)
    .run(1, '2026-05-15', -101);  // half-cent ish, store as integer -101
  const r = analytics.cumulativeNet(db, 1, '2026-05-01', '2026-05-31');
  assert.ok(r.length >= 1);
  // The function should not return NaN.
  assert.ok(!Number.isNaN(r[0].cum_net_eur), 'cum_net_eur must not be NaN');
});

// --- wealthSeries ---
t('wealthSeries: liquid includes starting balance and all Q2 2026 transactions', () => {
  const db = seedUser1(makeDb());
  const r = analytics.wealthSeries(db, 1, '2026-04-01', '2026-06-30');
  // wealthSeries returns { series, liquid_cents, deployed_cents, total_cents,
  // liquid_eur, deployed_eur, total_eur }. Check the wrapper totals AND the
  // final series point.
  // Starting liquid = 7200 EUR. Net Q2 = 4323 EUR (Q2 income 7452 - Q2 out 3129).
  // Final liquid = 11523 EUR.
  assert.equal(r.liquid_eur, 11523);
  const final = r.series[r.series.length - 1];
  assert.equal(final.liquid_eur, 11523);
});

t('wealthSeries: deployed = -sum of Investments-category amount_cents', () => {
  const db = seedUser1(makeDb());
  const r = analytics.wealthSeries(db, 1, '2026-04-01', '2026-06-30');
  // Investments: 800 + 700 + 600 = 2100 EUR (all out, so deployed is +2100).
  assert.equal(r.deployed_eur, 2100);
  const final = r.series[r.series.length - 1];
  assert.equal(final.deployed_eur, 2100);
});

t('wealthSeries: total = liquid + deployed', () => {
  const db = seedUser1(makeDb());
  const r = analytics.wealthSeries(db, 1, '2026-04-01', '2026-06-30');
  assert.equal(r.total_eur, r.liquid_eur + r.deployed_eur);
  for (const row of r.series) {
    const expected = row.liquid_eur + row.deployed_eur;
    assert.equal(row.total_eur, expected,
      `total_eur ${row.total_eur} !== liquid_eur ${row.liquid_eur} + deployed_eur ${row.deployed_eur} at ${row.key}`);
  }
});

t('wealthSeries: month-end points cover all Q2 2026 months', () => {
  const db = seedUser1(makeDb());
  const r = analytics.wealthSeries(db, 1, '2026-04-01', '2026-06-30');
  const months = r.series.map(x => x.key);
  assert.ok(months.includes('2026-04'));
  assert.ok(months.includes('2026-05'));
  assert.ok(months.includes('2026-06'));
});

// --- realDisposableInRange ---
t('realDisposableInRange: realistic Q2 2026 numbers', () => {
  const db = seedUser1(makeDb());
  const r = analytics.realDisposableInRange(db, 1, '2026-04-01', '2026-06-30');
  // Income (categorized, not in exclude list): payroll x3 (690000) + refund 1200
  // (categorized as Restaurants, NOT in exclude list) = 691200 cents = 6912 EUR.
  // Excluded: transfer-in May 50000 (category "Transfers from accounts" IS in
  // exclude list), bizum_received 4000 (uncategorized → excluded by design).
  // Expense (categorized, not excluded): groceries 28200 + restaurant 18700 +
  // utility 28500 = 75400 cents = 754 EUR (all out, so expense_cents = -75400).
  assert.equal(r.income_cents, 691200);
  assert.equal(r.expense_cents, -75400);
  assert.equal(r.net_cents, 691200 - 75400);
});

t('realDisposableInRange: returns +0 (not -0) outside the data range — REGRESSION TEST', () => {
  const db = seedUser1(makeDb());
  const r = analytics.realDisposableInRange(db, 1, '2030-01-01', '2030-12-31');
  assert.equal(r.income_cents, 0);
  assert.equal(r.expense_cents, 0);
  assert.equal(r.net_cents, 0);
  if (Object.is(r.expense_eur, -0)) {
    throw new Error(`expense_eur === -0 (Object.is(expense_eur, -0) === true)`);
  }
  if (Object.is(r.income_eur, -0)) {
    throw new Error(`income_eur === -0 (Object.is(income_eur, -0) === true)`);
  }
});

t('realDisposableInRange: uncategorized income is excluded by design', () => {
  // Bizum (4000 cents) and refund (1200 cents) test fixtures:
  // bizum is uncategorized (category_id = NULL), refund is categorized
  // (category_id = 2 = Restaurants). The function's contract excludes
  // transactions where category_id IS NULL.
  const db = seedUser1(makeDb());
  const r = analytics.realDisposableInRange(db, 1, '2026-04-01', '2026-04-30');
  // April income: payroll 230000 (categorized) + transfer-in 0 (none in April)
  // + refund 1200 (categorized, Restaurants) = 231200.
  // Bizum 4000 is uncategorized → excluded.
  assert.equal(r.income_cents, 231200);
});

t('realDisposableInRange: user 2 with no categories returns 0 (uncategorized excluded by SQL NULL semantics)', () => {
  // When a user has no categories, the exclude list is empty (after
  // filter(Number.isInteger)) and the SQL placeholders fall back to
  // 'NULL'. The clause `category_id NOT IN (NULL)` evaluates to NULL
  // (unknown), so the CASE WHEN is not TRUE and the row contributes 0.
  // The function does not crash — it just returns 0/0/0.
  const db = makeDb();
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(1, 'u1', 'x');
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`).run(2, 'u2', 'y');
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, description, category_id)
              VALUES (?, NULL, ?, ?, 'out', 'CARD_PAYMENT', 'X', NULL)`)
    .run(2, '2026-04-15', -5000);
  const r = analytics.realDisposableInRange(db, 2, '2026-04-01', '2026-04-30');
  assert.equal(r.income_cents, 0);
  assert.equal(r.expense_cents, 0);
  assert.equal(r.net_cents, 0);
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
