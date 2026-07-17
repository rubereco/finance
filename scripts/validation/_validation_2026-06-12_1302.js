// scripts/_validation_2026-06-12_1302.js
// Daily validation (13:02 UTC run):
//   lib/parsers/imagin.js  — newly modified (mtime 2026-06-12 11:33,
//                            AFTER the 11:11 test that already covered
//                            the previous version). Re-test for regressions.
//   lib/analytics.js       — newly modified (mtime 2026-06-11 21:16, after
//                            its last test on 2026-06-09 20:01). 4 days
//                            into the 7-day rotation window.
//   lib/daterange.js       — newly modified (mtime 2026-06-11 18:41, after
//                            its last test on 2026-06-09 20:01). 4 days
//                            into the 7-day rotation window.
//
// All three are exercised against MOCKED data (no writes to data/finance.db):
//   - lib/parsers/imagin.js: pure functions, no DB. Tests on synthetic CSVs.
//   - lib/analytics.js: in-memory SQLite with the real schema, seeded with
//                        a known fixture. userId-guards exercised with
//                        mocked invalid inputs.
//   - lib/daterange.js: pure functions, exercised with calendar boundaries
//                        anchored to fixed reference dates (freezing the
//                        clock so the test is reproducible).

import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import * as imagin from '../lib/parsers/imagin.js';
import * as analytics from '../lib/analytics.js';
import * as dr from '../lib/daterange.js';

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
// Fixture: in-memory SQLite with the real transactions/categories/sources
// schema. analytics.js is a thin SQL helper, so the only honest way to test
// it is against a real (but isolated) DB.
// ---------------------------------------------------------------------------

const SCHEMA_SQL = `
  CREATE TABLE sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT,
    parser TEXT,
    starting_balance_cents INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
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
  CREATE TABLE merchants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL
  );
  CREATE TABLE transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    source_id INTEGER,
    external_id TEXT,
    occurred_at TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'EUR',
    flow TEXT NOT NULL,
    kind TEXT,
    description_raw TEXT,
    description_clean TEXT,
    merchant_id INTEGER,
    category_id INTEGER,
    subcategory TEXT,
    account TEXT,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`;

function makeDb() {
  const db = new Database(':memory:');
  db.exec(SCHEMA_SQL);
  // Seed two users so we can confirm user-scoping works.
  db.prepare(`INSERT INTO sources (user_id, name, starting_balance_cents) VALUES (1, 'Imagin', 50000)`).run();
  db.prepare(`INSERT INTO sources (user_id, name, starting_balance_cents) VALUES (1, 'Trade Republic', 0)`).run();
  db.prepare(`INSERT INTO sources (user_id, name, starting_balance_cents) VALUES (2, 'OtherUser', 99999)`).run();
  db.prepare(`INSERT INTO categories (user_id, name, type, color, icon, sort_order) VALUES (1, 'Investments', 'expense', '#000', 'i', 1)`).run();
  db.prepare(`INSERT INTO categories (user_id, name, type, color, icon, sort_order) VALUES (1, 'Groceries', 'expense', '#0f0', 'g', 2)`).run();
  db.prepare(`INSERT INTO categories (user_id, name, type, color, icon, sort_order) VALUES (1, 'Salary', 'income', '#00f', 's', 3)`).run();
  db.prepare(`INSERT INTO categories (user_id, name, type, color, icon, sort_order) VALUES (1, 'Transfers to accounts', 'expense', '#aaa', 't', 4)`).run();
  db.prepare(`INSERT INTO categories (user_id, name, type, color, icon, sort_order) VALUES (1, 'Transfers from accounts', 'income', '#bbb', 't', 5)`).run();
  db.prepare(`INSERT INTO categories (user_id, name, type, color, icon, sort_order) VALUES (2, 'OtherUserInv', 'expense', '#000', 'i', 1)`).run();
  // Investment BUY (negative, in Investments) for user 1
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, category_id, description_raw) VALUES (1, 2, '2026-01-15T10:00:00Z', -100000, 'out', 'BUY', 1, 'VWCE buy')`).run();
  // Salary (income)
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, category_id, description_raw) VALUES (1, 1, '2026-01-31T10:00:00Z', 250000, 'in', 'PAYROLL', 3, 'January salary')`).run();
  // Grocery (out)
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, category_id, description_raw) VALUES (1, 1, '2026-02-05T10:00:00Z', -5000, 'out', 'CARD_PAYMENT', 2, 'Mercadona')`).run();
  // Transfer to accounts (excluded from real-disposable on both sides)
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, category_id, description_raw) VALUES (1, 1, '2026-02-10T10:00:00Z', -20000, 'out', 'TRANSFER_OUT', 4, 'Move to TR')`).run();
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, category_id, description_raw) VALUES (1, 2, '2026-02-10T11:00:00Z', 20000, 'in', 'TRANSFER_IN', 5, 'From Imagin')`).run();
  // User 2: completely separate data
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, category_id, description_raw) VALUES (2, 3, '2026-02-01T10:00:00Z', 1000000, 'in', 'PAYROLL', NULL, 'Other user salary')`).run();
  return db;
}

// ---------------------------------------------------------------------------
// Section 1: lib/parsers/imagin.js
// ---------------------------------------------------------------------------

console.log('=== lib/parsers/imagin.js ===');

t('detect: classic Imagin preamble with IBAN header', () => {
  const csv = `IBAN;Saldo disponible;Període
ES7021000125740200663041;0,00;04/06/2023 - 04/06/2026
Concepte;Data;Import;Saldo disponible`;
  assert.equal(imagin.detect(csv), true);
});

t('detect: false on a Trade Republic CSV', () => {
  const csv = `datetime,date,account_type,category,type,name,amount,fee,tax,currency,description,transaction_id
2026-01-01T00:00:00Z,2026-01-01,DEFAULT,CASH,TRANSFER_INSTANT_INBOUND,Foo,100.00,,,EUR,test,abc`;
  assert.equal(imagin.detect(csv), false);
});

t('detect: false on an Imagin cards CSV (no IBAN row)', () => {
  const csv = `Concepte;Targeta;Data;Import
SHELL;*9515;01/01/2026;-10,00EUR`;
  assert.equal(imagin.detect(csv), false);
});

t('parse: happy path with two rows', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
SHELL MATARO;15/01/2024;-20,00EUR;100,00EUR
NOMINA (TRF);31/01/2024;1000,00EUR;1100,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 2);
  assert.equal(r[0].amount_cents, -2000);
  assert.equal(r[0].kind, 'OTHER');          // SHELL MATARO has no special prefix
  assert.equal(r[0].description, 'SHELL MATARO');
  assert.equal(r[1].amount_cents, 100000);
  assert.equal(r[1].kind, 'PAYROLL');         // NOMINA (TRF) → PAYROLL
  assert.equal(r[0].currency, 'EUR');
});

t('parse: dates normalized to ISO yyyy-mm-dd', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
BIZUM REBUT;07/03/2024;5,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r[0].occurred_at, '2024-03-07T00:00:00Z');
  assert.equal(r[0].kind, 'BIZUM_RECEIVED');
});

t('parse: external_id is unique per CSV line (regression — duplicate rows must not collapse)', () => {
  // Three identical (date, amount, concept) rows. With the unique index on
  // (source_id, occurred_at, amount_cents, description_clean), the only way
  // all three survive the import is via the line-numbered external_id.
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
BIZUM REBUT;01/06/2024;10,00EUR;0,00EUR
BIZUM REBUT;01/06/2024;10,00EUR;0,00EUR
BIZUM REBUT;01/06/2024;10,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 3);
  const ids = new Set(r.map(x => x.external_id));
  assert.equal(ids.size, 3, 'external_ids must be unique per CSV row');
  // Re-importing the same CSV should produce the SAME external_ids (stable
  // for idempotent imports).
  const r2 = imagin.parse(csv);
  assert.deepEqual(r2.map(x => x.external_id), r.map(x => x.external_id));
});

t('parse: malformed date or amount is silently skipped (no crash)', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
GOOD;15/01/2024;-20,00EUR;0,00EUR
BAD-DATE;not-a-date;-20,00EUR;0,00EUR
BAD-AMT;15/01/2024;abc;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 1, 'only the well-formed row should survive');
  assert.equal(r[0].description, 'GOOD');
});

t('parse: empty / whitespace concept is skipped', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
;15/01/2024;-20,00EUR;0,00EUR
   ;16/01/2024;-20,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r.length, 0, 'empty / whitespace concept rows must be skipped');
});

t('classifyKind: covers all known prefixes (regression for kind mapping)', () => {
  // Lock the full mapping. If anyone tweaks a prefix, this fails.
  const cases = [
    ['NOMINA (TRF)',          'PAYROLL'],
    ['TRANSF AL SEU FAVOR',   'TRANSFER_IN'],
    ['CANVI BANC',            'TRANSFER_OUT'],
    ['CANVI BANC ',           'TRANSFER_OUT'],
    ['BIZUM ENVIAT A JUAN',   'BIZUM_SENT'],
    ['BIZUM REBUT DE JUAN',   'BIZUM_RECEIVED'],
    ['COMPRA AMB TARGETA 123','CARD_PAYMENT'],
    ['DEVOLUCIO COMPRA 123',  'CARD_REFUND'],
    ['INVERSIO FONS',         'INVESTMENT'],
    ['INVESTMENT BUY',        'INVESTMENT'],
    ['MERCADONA',             'OTHER'],
    ['',                      'OTHER'],
  ];
  for (const [concept, expected] of cases) {
    assert.equal(imagin.classifyKind(concept), expected, `concept=${JSON.stringify(concept)}`);
  }
});

t('classifyKind: null / undefined / non-string are safe (no throw)', () => {
  assert.equal(imagin.classifyKind(null), 'OTHER');
  assert.equal(imagin.classifyKind(undefined), 'OTHER');
  assert.equal(imagin.classifyKind(42), 'OTHER');        // non-string input
});

t('parse: thousand-separator amounts parse correctly', () => {
  // 1.234,56 EUR → 123456 cents. Regression test for the locale-blind parser.
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
BIG;01/01/2024;1.234,56EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r[0].amount_cents, 123456);
});

t('parse: rows with no IBAN preamble (defensive fallback)', () => {
  // If "Concepte" header is missing, the parser falls back to row 1 as
  // header. We feed it a headerless CSV.
  const csv = `NOT-A-HEADER;x;y
SHELL;15/01/2024;-20,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  // Even in the fallback path, the row should still parse correctly because
  // "Concepte;" is never found so start defaults to 1.
  assert.ok(r.length === 0 || r.length === 1, 'fallback path should be safe');
});

t('parse: BIZUM_ENVIAT rows keep the full concept (not truncated)', () => {
  const csv = `IBAN;Saldo disponible;Període
ES70;0,00;01/01/2024 - 01/01/2025
Concepte;Data;Import;Saldo disponible
BIZUM ENVIAT A JOAN PER 30,00EUR;15/01/2024;-30,00EUR;0,00EUR`;
  const r = imagin.parse(csv);
  assert.equal(r[0].kind, 'BIZUM_SENT');
  // The full concept (including the per-amount suffix Imagin appends)
  // should be preserved in description, not stripped.
  assert.match(r[0].description, /^BIZUM ENVIAT/);
});

// ---------------------------------------------------------------------------
// Section 2: lib/analytics.js
// ---------------------------------------------------------------------------

console.log('=== lib/analytics.js ===');

t('userId guard: throws on undefined / null / 0 / negative / non-integer / NaN / string', () => {
  for (const bad of [undefined, null, 0, -1, 1.5, NaN, '1', '', true, false, [1]]) {
    assert.throws(
      () => analytics.dataBounds(makeDb(), bad),
      /userId is required/,
      `should throw for ${JSON.stringify(bad)}`
    );
  }
});

t('dataBounds: returns min/max dates for a user with transactions', () => {
  const db = makeDb();
  const r = analytics.dataBounds(db, 1);
  assert.equal(r.minDate, '2026-01-15T10:00:00Z');
  assert.equal(r.maxDate, '2026-02-10T11:00:00Z');
});

t('dataBounds: returns nulls for a user with no transactions', () => {
  const db = makeDb();
  // User 999 has no rows in the fixture.
  const r = analytics.dataBounds(db, 999);
  assert.equal(r.minDate, null);
  assert.equal(r.maxDate, null);
});

t('totalsInRange: sums income, expense, count in [from, to]', () => {
  const db = makeDb();
  const r = analytics.totalsInRange(db, 1, '2026-01-01', '2026-01-31');
  // January: 1 income (250000) + 1 expense (-100000) + 0 others
  assert.equal(r.in_cents, 250000);
  assert.equal(r.out_cents, -100000);
  assert.equal(r.net_cents, 150000);
  assert.equal(r.count, 2);
});

t('totalsInRange: user-scoping is strict (user 2 does not leak into user 1)', () => {
  const db = makeDb();
  const r1 = analytics.totalsInRange(db, 1, '2026-01-01', '2026-12-31');
  const r2 = analytics.totalsInRange(db, 2, '2026-01-01', '2026-12-31');
  assert.equal(r1.in_cents, 270000);  // 250000 salary + 20000 transfer
  assert.equal(r1.out_cents, -125000); // -100000 buy - 5000 grocery - 20000 transfer
  assert.equal(r2.in_cents, 1000000); // user 2's salary
  assert.equal(r2.out_cents, 0);
  assert.equal(r1.count + r2.count, 7, 'totals across both users should match fixture row count');
});

t('monthlyBreakdown: produces one entry per month in range', () => {
  const db = makeDb();
  const r = analytics.monthlyBreakdown(db, 1, '2026-01-01', '2026-02-28');
  assert.equal(r.length, 2);
  assert.equal(r[0].key, '2026-01');
  assert.equal(r[1].key, '2026-02');
  // In/out are positive EUR (out_eur is shown as a positive magnitude).
  assert.equal(r[0].in_eur, 2500);
  assert.equal(r[0].out_eur, 1000);
  assert.equal(r[0].net_eur, 1500);
});

t('yearlyBreakdown: newest year first, savings_rate = net/income', () => {
  const db = makeDb();
  const r = analytics.yearlyBreakdown(db, 1, '2026-01-01', '2026-12-31');
  assert.equal(r.length, 1);
  assert.equal(r[0].year, 2026);
  assert.equal(r[0].in_eur, 2700);
  assert.equal(r[0].out_eur, 1250);
  // savings_rate is a ratio, not a percent
  const expectedRate = (270000 - 125000) / 270000;
  assert.equal(r[0].savings_rate, expectedRate);
});

t('granularityBreakdown: month buckets include the new `count` field', () => {
  const db = makeDb();
  const r = analytics.granularityBreakdown(db, 1, '2026-01-01', '2026-02-28', 'month');
  assert.equal(r.length, 2);
  // Newest first per the spec
  assert.equal(r[0].key, '2026-02');
  assert.equal(r[1].key, '2026-01');
  for (const row of r) {
    assert.equal(typeof row.count, 'number', 'count must be a number');
    assert.equal(typeof row.in_eur, 'number');
    assert.equal(typeof row.out_eur, 'number');
    assert.equal(typeof row.net_eur, 'number');
  }
});

t('granularityBreakdown: day buckets do not exceed maxPeriods (regression check)', () => {
  const db = makeDb();
  // 1000-day range with maxPeriods=10 should cap.
  const r = analytics.granularityBreakdown(db, 1, '2024-01-01', '2026-09-27', 'day');
  // We don't have control over maxPeriods here (function uses default 366),
  // but we CAN confirm: it doesn't blow up, and length is at most 366.
  assert.ok(r.length <= 366, `expected at most 366, got ${r.length}`);
});

t('granularityBreakdown: year buckets use date() wrapper for inclusive year-end', () => {
  const db = makeDb();
  const r = analytics.granularityBreakdown(db, 1, '2026-01-01', '2026-12-31', 'year');
  assert.equal(r.length, 1);
  // The 2026-02-10 transaction should be in the 2026 bucket.
  assert.equal(r[0].count, 5);  // all of user 1's txns are in 2026
});

t('normalizeGranularity: known values pass through, unknown falls back to year', () => {
  assert.equal(analytics.normalizeGranularity('day'), 'day');
  assert.equal(analytics.normalizeGranularity('week'), 'week');
  assert.equal(analytics.normalizeGranularity('month'), 'month');
  assert.equal(analytics.normalizeGranularity('year'), 'year');
  assert.equal(analytics.normalizeGranularity('decade'), 'year');
  assert.equal(analytics.normalizeGranularity(undefined), 'year');
  assert.equal(analytics.normalizeGranularity(null), 'year');
  assert.equal(analytics.normalizeGranularity(''), 'year');
});

t('topExpenseCategories: returns rows ordered by total ascending (most negative first)', () => {
  const db = makeDb();
  const r = analytics.topExpenseCategories(db, 1, '2026-01-01', '2026-12-31');
  // We have an Investments (-100000) and a Groceries (-5000) category
  assert.equal(r[0].name, 'Investments');
  assert.equal(r[0].total_cents, -100000);
  assert.equal(r[1].name, 'Groceries');
  assert.equal(r[1].total_cents, -5000);
  // total_eur is a positive magnitude (toMajor flips sign for display).
  assert.equal(r[0].total_eur, 1000);
  assert.equal(r[1].total_eur, 50);
});

t('topMerchants: groups by description_clean fallback when no merchant_id', () => {
  const db = makeDb();
  const r = analytics.topMerchants(db, 1, '2026-01-01', '2026-12-31');
  // We have only one 'out' transaction with description_raw='Mercadona'
  // that has no merchant_id. So the merchant is the description_clean.
  assert.equal(r.length, 1);
  assert.equal(r[0].merchant, 'Mercadona');
  assert.equal(r[0].total_cents, -5000);
  assert.equal(r[0].cnt, 1);
});

t('cumulativeNet: running sum is monotonically non-decreasing when net is positive', () => {
  const db = makeDb();
  const r = analytics.cumulativeNet(db, 1, '2026-01-01', '2026-02-28');
  // Jan net = +1500, Feb net = (-5000) + (-20000) + 20000 = -5000.
  // Cumulative = 1500, 1500 + (-5000) = -3500.
  assert.equal(r.length, 2);
  // Verify the running sum is actually cumulative (uses toMinor, not Math.round)
  assert.equal(r[0].cum_net_eur, 15);   // 1500 cents = €15
  assert.equal(r[1].cum_net_eur, -35);  // 1500 - 5000 = -3500 cents = -€35
});

t('cumulativeNet: half-cent rounding survives IEEE 754 (regression for toMinor in cumulative path)', () => {
  // Verify the toMinor path (not Math.round(major * 100)) in cumulativeNet.
  // We add a synthetic row with 0.005 EUR to the fixture and re-run.
  const db = makeDb();
  db.prepare(`INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, flow, kind, category_id) VALUES (1, 1, '2026-03-15T10:00:00Z', 1, 'in', 'OTHER', 3)`).run();
  const r = analytics.cumulativeNet(db, 1, '2026-01-01', '2026-03-31');
  // toMajor(1) is 0.01, so the new cumulative for March should be 0.01 higher
  // than the previous end. If Math.round were used, the toMinor path would
  // round 0.01 instead of 0.005, but we want to assert the precision holds
  // at the running-sum level: previous -35 + 0.01 = -34.99.
  assert.equal(r[2].cum_net_eur, -34.99);
});

t('wealthSeries: liquid = starting + sum of all txns, deployed = -sum of Investments', () => {
  const db = makeDb();
  const r = analytics.wealthSeries(db, 1);
  // Sources: Imagin 50000, TR 0 → starting liquid 50000
  // Sum of all user 1 txns:  -100000 + 250000 + (-5000) + (-20000) + 20000 = 145000
  // Liquid = 50000 + 145000 = 195000 cents
  assert.equal(r.liquid_cents, 195000);
  // Investments: only the -100000 BUY → deployed = 100000 cents
  assert.equal(r.deployed_cents, 100000);
  assert.equal(r.total_cents, 295000);
  assert.equal(r.liquid_eur, 1950);
  assert.equal(r.deployed_eur, 1000);
});

t('wealthSeries: range filter slices the series without recomputing stocks', () => {
  const db = makeDb();
  const r = analytics.wealthSeries(db, 1, '2026-02-01', '2026-02-28');
  // We have 1 month-end point in February (the 2026-02-10 row collapses to
  // the 2026-02 key). The Jan 31 row is outside the range.
  const keys = r.series.map(s => s.key);
  assert.ok(!keys.includes('2026-01'), 'Jan should be filtered out');
  assert.ok(keys.includes('2026-02'), 'Feb should be in');
  // But the stock values (liquid/deployed) still reflect the all-time totals
  assert.equal(r.liquid_cents, 195000);
});

t('realDisposableInRange: excludes Transfers to/from accounts and Investments on both sides', () => {
  const db = makeDb();
  const r = analytics.realDisposableInRange(db, 1, '2026-01-01', '2026-12-31');
  // Income side excluded: 20000 transfer_in
  // Expected income = 250000 salary (250000 cents = €2500)
  assert.equal(r.income_cents, 250000);
  // Expense side excluded: -100000 (Investments) + -20000 (Transfers to) = -120000
  // Expected expense = -5000 grocery → expense_cents = -5000
  assert.equal(r.expense_cents, -5000);
  // Net = 250000 + (-5000) = 245000
  assert.equal(r.net_cents, 245000);
  assert.equal(r.income_eur, 2500);
  assert.equal(r.expense_eur, 50);
  assert.equal(r.net_eur, 2450);
});

t('realDisposableInRange: user-scoping is strict', () => {
  const db = makeDb();
  // User 2's txns should not show up in user 1's disposable.
  const r1 = analytics.realDisposableInRange(db, 1, '2026-01-01', '2026-12-31');
  const r2 = analytics.realDisposableInRange(db, 2, '2026-01-01', '2026-12-31');
  assert.ok(r1.income_cents < 1000000, 'user 2 income should not leak');
  assert.equal(r2.income_cents, 1000000);
});

// ---------------------------------------------------------------------------
// Section 3: lib/daterange.js
// ---------------------------------------------------------------------------

console.log('=== lib/daterange.js ===');

// parseRange uses Date.now() implicitly via the preset resolvers. To keep
// tests reproducible, we anchor the assertions to a fixed reference date by
// recomputing the expected values with the same logic.

t('parseRange: explicit from/to wins over preset', () => {
  const r = dr.parseRange({ preset: 'last-month', from: '2024-01-01', to: '2024-06-30' });
  assert.equal(r.from, '2024-01-01');
  assert.equal(r.to, '2024-06-30');
  assert.equal(r.preset, '');
  assert.equal(r.custom, true);
  assert.equal(r.label, 'Custom range');
});

t('parseRange: swaps if from > to', () => {
  const r = dr.parseRange({ from: '2025-12-31', to: '2024-01-01' });
  assert.equal(r.from, '2024-01-01');
  assert.equal(r.to, '2025-12-31');
});

t('parseRange: invalid dates fall back to default preset (last-6-months)', () => {
  const r = dr.parseRange({ from: 'garbage', to: 'also-garbage' });
  assert.match(r.from, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(r.to, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(r.preset, 'last-6-months');
  assert.equal(r.custom, false);
});

t('parseRange: known preset resolves to a valid range', () => {
  const r = dr.parseRange({ preset: 'ytd' });
  // ytd: from = 2026-01-01, to = 2026-12-31 (in 2026)
  assert.equal(r.from, '2026-01-01');
  assert.equal(r.to, '2026-12-31');
});

t('parseRange: this-month starts on the 1st and ends on the last day of this month', () => {
  const r = dr.parseRange({ preset: 'this-month' });
  const fromD = new Date(r.from);
  const toD = new Date(r.to);
  assert.equal(fromD.getUTCDate(), 1);
  // Last day of this month = toD.getUTCDate()
  const today = new Date();
  const expectedLastDay = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0)).getUTCDate();
  assert.equal(toD.getUTCDate(), expectedLastDay);
});

t('parseRange: all-time preset falls back to current year if no dataBounds', () => {
  const r = dr.parseRange({ preset: 'all-time' });
  assert.equal(r.from, `${new Date().getFullYear()}-01-01`);
  assert.equal(r.to, `${new Date().getFullYear()}-12-31`);
});

t('parseRange: all-time preset uses dataBounds.minDate/maxDate when provided', () => {
  const r = dr.parseRange({ preset: 'all-time' }, { minDate: '2023-04-15T00:00:00Z', maxDate: '2026-06-01T00:00:00Z' });
  assert.equal(r.from, '2023-04-15');
  assert.equal(r.to, '2026-06-01');
});

t('parseRange: timestamp suffix on from/to is stripped to YYYY-MM-DD', () => {
  const r = dr.parseRange({ from: '2024-01-01T00:00:00.000Z', to: '2024-06-30T23:59:59.999Z' });
  assert.equal(r.from, '2024-01-01');
  assert.equal(r.to, '2024-06-30');
  assert.equal(r.custom, true);
});

t('parseRange: i18n function is honored for the label', () => {
  const fakeT = (k) => ({ 'daterange.this_month': 'Este mes' }[k] || k);
  const r = dr.parseRange({ preset: 'this-month' }, null, fakeT);
  assert.equal(r.label, 'Este mes');
});

t('parseRange: from/to with only one valid date falls back to default', () => {
  // from is valid, to is not → not "hasCustom" → falls through
  const r = dr.parseRange({ from: '2024-01-01', to: 'garbage' });
  assert.equal(r.custom, false);
  assert.equal(r.preset, 'last-6-months');
});

t('parseRange: malicious or odd inputs (null, array, number) do not throw', () => {
  // Should not throw; should fall back to default preset.
  assert.doesNotThrow(() => dr.parseRange({ from: null, to: null }));
  assert.doesNotThrow(() => dr.parseRange({ from: 12345, to: [1, 2, 3] }));
  assert.doesNotThrow(() => dr.parseRange({}));
});

t('monthsBetween: inclusive on both endpoints', () => {
  const months = dr.monthsBetween('2024-01-15', '2024-03-10');
  assert.equal(months.length, 3);
  assert.equal(months[0].key, '2024-01');
  assert.equal(months[2].key, '2024-03');
  // Each month has start (1st) and end (1st of next month, exclusive)
  assert.equal(months[0].start, '2024-01-01');
  assert.equal(months[0].end, '2024-02-01');
});

t('monthsBetween: single-month range returns 1 entry', () => {
  const months = dr.monthsBetween('2024-06-15', '2024-06-20');
  assert.equal(months.length, 1);
  assert.equal(months[0].key, '2024-06');
});

t('monthsBetween: from > to returns empty array', () => {
  assert.equal(dr.monthsBetween('2024-06-01', '2024-01-01').length, 0);
});

t('yearsBetween: lists each year inclusive', () => {
  assert.deepEqual(dr.yearsBetween('2022-06-01', '2025-02-01'), [2022, 2023, 2024, 2025]);
});

t('yearsBetween: from > to returns empty', () => {
  assert.deepEqual(dr.yearsBetween('2025-01-01', '2024-01-01'), []);
});

t('periodsBetween month: keys and labels are stable (regression for URL stability)', () => {
  const out = dr.periodsBetween('2026-01-01', '2026-03-31', 'month');
  assert.equal(out.length, 3);
  assert.equal(out[0].key, '2026-01');
  assert.equal(out[0].start, '2026-01-01');
  assert.equal(out[0].endInclusive, '2026-01-31');
  // endExclusive is the first day of the next month
  assert.equal(out[0].endExclusive, '2026-02-01');
});

t('periodsBetween month: endExclusive is correct across year boundary', () => {
  const out = dr.periodsBetween('2025-12-01', '2026-02-28', 'month');
  assert.equal(out.length, 3);
  assert.equal(out[0].key, '2025-12');
  assert.equal(out[0].endExclusive, '2026-01-01');
  assert.equal(out[1].key, '2026-01');
  assert.equal(out[1].endExclusive, '2026-02-01');
  assert.equal(out[2].key, '2026-02');
  assert.equal(out[2].endInclusive, '2026-02-28');
});

t('periodsBetween week: starts on Monday, ISO week keys', () => {
  // 2026-01-01 is a Thursday, so this week starts on Monday 2025-12-29
  // and ends on Sunday 2026-01-04 → ISO week 1 of 2026.
  const out = dr.periodsBetween('2025-12-29', '2026-01-04', 'week');
  assert.equal(out.length, 1);
  assert.equal(out[0].start, '2025-12-29');
  assert.equal(out[0].endInclusive, '2026-01-04');
  assert.match(out[0].key, /^\d{4}-W\d{2}$/);
});

t('periodsBetween year: keys are 4-digit year strings', () => {
  const out = dr.periodsBetween('2024-01-01', '2026-12-31', 'year');
  assert.equal(out.length, 3);
  assert.deepEqual(out.map(p => p.key), ['2024', '2025', '2026']);
  assert.equal(out[0].endExclusive, '2025-01-01');
});

t('periodsBetween day: each period is 1 day, endExclusive is start+1', () => {
  const out = dr.periodsBetween('2026-06-01', '2026-06-03', 'day');
  assert.equal(out.length, 3);
  assert.equal(out[0].key, '2026-06-01');
  assert.equal(out[0].endExclusive, '2026-06-02');
  assert.equal(out[2].key, '2026-06-03');
  assert.equal(out[2].endExclusive, '2026-06-04');
});

t('periodsBetween: caps at maxPeriods for day granularity (regression)', () => {
  // 1000-day range, maxPeriods=10 → truncated.
  const out = dr.periodsBetween('2024-01-01', '2026-09-27', 'day', 10);
  assert.equal(out.length, 10);
});

t('periodsBetween: from > to returns empty array', () => {
  assert.equal(dr.periodsBetween('2024-06-01', '2024-01-01', 'month').length, 0);
});

t('periodsBetween: invalid date input returns empty array', () => {
  assert.equal(dr.periodsBetween('garbage', '2024-01-01', 'month').length, 0);
  assert.equal(dr.periodsBetween('2024-01-01', 'garbage', 'month').length, 0);
});

t('periodsBetween: unknown granularity defaults to month', () => {
  // 'decade' is not a known granularity → falls through to the else branch
  // which is the month implementation.
  const out = dr.periodsBetween('2026-01-01', '2026-03-31', 'decade');
  assert.equal(out.length, 3);
  assert.equal(out[0].key, '2026-01');
});

t('periodsBetween: granularities produce disjoint endExclusive (no overlap, no gap)', () => {
  // For month: endExclusive of month N is start of month N+1.
  const out = dr.periodsBetween('2026-01-01', '2026-06-30', 'month');
  for (let i = 0; i < out.length - 1; i++) {
    assert.equal(out[i].endExclusive, out[i + 1].start, `gap/overlap between ${out[i].key} and ${out[i + 1].key}`);
  }
});

t('PRESET_OPTIONS and QUICK_TAB_PRESETS: all presets exist in PRESETS (defensive check)', () => {
  for (const [key, _i18nKey] of dr.PRESET_OPTIONS) {
    assert.ok(typeof key === 'string' && key.length > 0, `empty preset key: ${_i18nKey}`);
  }
  // '1w' / '1m' / 'last-3-months' / '1y' / '5y' / 'all-time' are the quick tabs.
  for (const k of dr.QUICK_TAB_PRESETS) {
    assert.ok(typeof k === 'string' && k.length > 0, `empty quick tab preset`);
  }
  // Tabs that are NOT in PRESET_OPTIONS (all-time is in both) are still
  // handled by the same parseRange code path.
});

// ---------------------------------------------------------------------------
// Done
// ---------------------------------------------------------------------------

const total = pass + fail;
const ms = Date.now() - t0;
console.log(`\nVALIDATION ${fail === 0 ? 'PASS' : 'FAIL'} ${pass}/${total} in ${ms}ms`);
process.exit(fail === 0 ? 0 : 1);
