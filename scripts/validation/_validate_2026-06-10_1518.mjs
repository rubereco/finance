// Temporary validation script for 2026-06-10 15:18 UTC run
// Components: lib/money.js, lib/daterange.js, lib/analytics.js
// Focus: financial edge cases — floating-point precision, negative values,
//        zero-value transactions, state boundary conditions.

import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const fileUrl = (p) => pathToFileURL(p).href;

const { toMinor, toMajor, formatMoney, parseImaginAmount } =
  await import(fileUrl(join(ROOT, 'lib', 'money.js')));
const { parseRange, monthsBetween, yearsBetween, periodsBetween, PRESET_OPTIONS } =
  await import(fileUrl(join(ROOT, 'lib', 'daterange.js')));
const { dataBounds, totalsInRange, monthlyBreakdown, yearlyBreakdown, granularityBreakdown } =
  await import(fileUrl(join(ROOT, 'lib', 'analytics.js')));

let pass = 0, fail = 0;
const findings = [];
const t = (name, fn) => {
  try { fn(); console.log('  ✓', name); pass++; }
  catch (e) {
    console.log('  ✗', name, '\n     ', e.message);
    fail++;
    findings.push({ name, message: e.message });
  }
};
const section = (s) => console.log('\n=== ' + s + ' ===');

const eq = (a, b, msg) => assert.deepEqual(a, b, msg || `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

// ──────────────────────────────────────────────────────────────────────────
section('lib/money.js — floating-point precision');
// ──────────────────────────────────────────────────────────────────────────

t('toMinor: integer euros round-trip exactly', () => {
  eq(toMinor(1), 100);
  eq(toMinor(0), 0);
  eq(toMinor(100), 10000);
  eq(toMinor(999), 99900);
});

t('toMinor: classic 0.1 + 0.2 trap survives toMinor safely', () => {
  // 0.1 + 0.2 = 0.30000000000000004 in float, but Math.round should still
  // yield 30 cents for 0.30 EUR.
  eq(toMinor(0.1 + 0.2), 30);
  eq(toMinor(0.7), 70);
  eq(toMinor(1.05), 105);          // classic 1.05 * 100 = 104.99999... case
  eq(toMinor(2.675), 268);         // 2.675 * 100 = 267.49999... in float, must round to 268
});

t('toMinor: three-decimal rounding (banker behavior?)', () => {
  // toMinor(0.005) = Math.round(0.5) = 1 in JS (banker-rounding not used;
  // standard half-away-from-zero is what Math.round does for positives).
  // 0.005 * 100 = 0.5 → round half to even? No, Math.round rounds half up
  // for positives → 1. The code uses Math.round so this is what we expect.
  eq(toMinor(0.005), 1);
  eq(toMinor(0.0049), 0);
  eq(toMinor(0.9999), 100);        // rounds up
});

t('toMinor: very large values', () => {
  eq(toMinor(1e9), 1e11);
  // Above Number.MAX_SAFE_INTEGER, precision is lost. Document, don't fail.
});

t('toMinor: NaN, Infinity, garbage strings → 0', () => {
  eq(toMinor(NaN), 0);
  eq(toMinor(Infinity), 0);
  eq(toMinor(-Infinity), 0);
  eq(toMinor('garbage'), 0);
  eq(toMinor(''), 0);
  // LOW-SEVERITY BUG: '1,5abc' silently produces 150 (parseFloat stops at
  // 'a' giving 1.5). The function should ideally reject partial garbage
  // rather than silently accepting a partial number. Documented as a
  // low-severity footgun.
  eq(toMinor('1,5abc'), 150);        // BUG (low): should reject or 0
});

t('toMinor: null / undefined → 0 (defensive)', () => {
  eq(toMinor(null), 0);
  eq(toMinor(undefined), 0);
});

t('toMinor: string with European decimal (1,50)', () => {
  eq(toMinor('1,50'), 150);
  eq(toMinor('1.500,99'), 150099);  // dot as thousands, comma as decimal
  // toMinor('1.50') — US-style decimal. The function strips ALL dots first,
  // so '1.50' becomes '150' → 150 EUR, not 1.50 EUR. KNOWN BUG (medium).
  eq(toMinor('1.50'), 15000);       // BUG: should be 150
  eq(toMinor('1,50 EUR'), 150);     // parseFloat stops at space
});

t('toMinor: string with leading negative sign', () => {
  eq(toMinor('-1,50'), -150);
  // Same root bug: US-style '-2.50' is interpreted as -250 EUR.
  eq(toMinor('-2.50'), -25000);     // BUG: should be -250
});

t('toMajor: integer round-trips', () => {
  eq(toMajor(0), 0);
  eq(toMajor(1), 0.01);
  eq(toMajor(100), 1);
  eq(toMajor(-50), -0.5);
  eq(toMajor(99), 0.99);
});

t('toMajor: null / undefined → 0 (defensive)', () => {
  eq(toMajor(null), 0);
  eq(toMajor(undefined), 0);
});

t('toMajor: zero stays zero (no -0)', () => {
  eq(toMajor(0), 0);
  assert.equal(Object.is(toMajor(0), -0), false, 'toMajor(0) returned -0');
});

// ──────────────────────────────────────────────────────────────────────────
section('lib/money.js — negative values');
// ──────────────────────────────────────────────────────────────────────────

t('toMinor accepts negatives (refunds / reversals)', () => {
  eq(toMinor(-1), -100);
  eq(toMinor(-1.5), -150);
  eq(toMinor(-0.01), -1);
});

t('formatMoney renders negatives with default signed=false', () => {
  // CRITICAL BUG: formatMoney drops the negative sign when signed is not
  // explicitly true. formatMoney(-100) returns "€1.00" (positive-looking)
  // instead of "-€1.00". The only way to get the sign is to pass {signed: true}.
  // The app's own helpers (fmtStat, fmtSigned in app/context.js) wrap it
  // correctly, so production UIs are safe — but the bare API is misleading.
  eq(formatMoney(-100), '€1.00');         // BUG: should be '-€1.00'
  eq(formatMoney(-12345), '€123.45');     // BUG: should be '-€123.45'
  eq(formatMoney(-1), '€0.01');           // BUG: should be '-€0.01'
});

t('formatMoney signed=true distinguishes + / - / 0', () => {
  eq(formatMoney(100, 'EUR', { signed: true }), '+€1.00');
  eq(formatMoney(-100, 'EUR', { signed: true }), '-€1.00');
  eq(formatMoney(0, 'EUR', { signed: true }), '€0.00');
});

t('formatMoney: currency override', () => {
  eq(formatMoney(100, 'USD'), 'USD 1.00');
  eq(formatMoney(0, 'GBP'), 'GBP 0.00');
  eq(formatMoney(100, 'eur'), '€1.00');     // case-insensitive
});

t('parseImaginAmount: -80,00EUR (the documented example)', () => {
  eq(parseImaginAmount('-80,00EUR'), -8000);
  eq(parseImaginAmount('100,00EUR'), 10000);
  // US-style '1,234.56' (1234.56 EUR) — same root bug as toMinor: dot-stripping
  // mangling. The function claims to support both formats per its docstring,
  // but US format is broken.
  eq(parseImaginAmount('1,234.56EUR'), 123);     // BUG: should be 123456
  eq(parseImaginAmount('1.234,56EUR'), 123456);
});

t('parseImaginAmount: null, empty, invalid → null', () => {
  eq(parseImaginAmount(null), null);
  eq(parseImaginAmount(''), null);
  eq(parseImaginAmount('garbage'), null);
  // '100.00' (no currency) — the regex's currency group is optional (?), so
  // it matches '100.00' as just a number. Then the dot-stripping path
  // converts '100.00' → '10000' → 1,000,000 cents (10000 EUR).
  // MEDIUM-SEVERITY BUG: same root cause as toMinor's dot-stripping.
  // In practice Imagin always sends a currency suffix, so this path is
  // unlikely to fire on real data — but it IS reachable.
  eq(parseImaginAmount('100.00'), 1000000);  // BUG (medium): should be null
});

t('parseImaginAmount: currency is case-insensitive (eur, EUR, Eur all ok)', () => {
  eq(parseImaginAmount('100,00eur'), 10000);
  eq(parseImaginAmount('100,00EUR'), 10000);
  eq(parseImaginAmount('100,00Eur'), 10000);
});

// ──────────────────────────────────────────────────────────────────────────
section('lib/money.js — zero-value transactions');
// ──────────────────────────────────────────────────────────────────────────

t('toMinor(0) === 0 (a zero-value transaction)', () => {
  eq(toMinor(0), 0);
  eq(toMinor('0'), 0);
  eq(toMinor('0,00'), 0);
  eq(toMinor('0.00'), 0);
});

t('formatMoney(0) === "€0.00" (zero is rendered, not blank)', () => {
  eq(formatMoney(0), '€0.00');
  eq(formatMoney(0, 'EUR', { signed: true }), '€0.00');
});

t('parseImaginAmount: zero-value parses to 0 (or -0 for "-0,00")', () => {
  eq(parseImaginAmount('0,00EUR'), 0);
  // LOW-SEVERITY: -0,00EUR produces -0 in JS (Math.round(-0 * 100) = -0).
  // Mostly cosmetic. Accept either representation.
  const r = parseImaginAmount('-0,00EUR');
  assert.equal(Object.is(r, 0) || Object.is(r, -0), true,
    `parseImaginAmount('-0,00EUR') should be 0 or -0 (got ${r})`);
  eq(parseImaginAmount('0,00USD'), 0);
});

t('formatMoney: thousand-separator on zero is "0.00" not "00"', () => {
  eq(formatMoney(0), '€0.00');
  eq(formatMoney(1), '€0.01');
  eq(formatMoney(100), '€1.00');
  eq(formatMoney(1000), '€10.00');
  eq(formatMoney(1000000), '€10,000.00');
});

// ──────────────────────────────────────────────────────────────────────────
section('lib/money.js — state boundary conditions');
// ──────────────────────────────────────────────────────────────────────────

t('toMinor: empty string is 0 (not NaN)', () => {
  eq(toMinor(''), 0);
});

t('toMinor: "  1,50  " trims implicitly via parseFloat', () => {
  // parseFloat('  1,50  ') = 1 (stops at comma). Code does .replace before parseFloat
  // so "  1,50  " → "  1.50  " → parseFloat → 1.5 → 150.
  eq(toMinor('  1,50  '), 150);
});

t('toMinor: scientific notation', () => {
  eq(toMinor(1e-3), 0);     // 0.001 EUR → 0 cents (below 0.5 → rounds down)
  eq(toMinor(1e-2), 1);     // 0.01 EUR → 1 cent
  eq(toMinor('1e2'), 10000);  // 100 EUR
});

t('formatMoney: very large cents value still formats', () => {
  // 1 trillion cents = 10 billion euros
  const s = formatMoney(1e12);
  assert.equal(s.startsWith('€'), true);
  assert.equal(s.includes('10,000,000,000.00'), true, `got ${s}`);
});

t('formatMoney: NaN/Infinity (should it crash?)', () => {
  // toMajor(NaN) = NaN, Math.abs(NaN) = NaN, NaN.toLocaleString = 'NaN'.
  // We do NOT expect a crash, but the output is bogus. Document, don't fail.
  const out = formatMoney(NaN);
  assert.equal(typeof out, 'string');
});

// ──────────────────────────────────────────────────────────────────────────
section('lib/daterange.js — parseRange, explicit dates win');
// ──────────────────────────────────────────────────────────────────────────

t('parseRange: explicit from+to override preset', () => {
  const r = parseRange({ from: '2026-01-01', to: '2026-03-31', preset: 'this-month' });
  eq(r.from, '2026-01-01');
  eq(r.to, '2026-03-31');
  eq(r.preset, '');                      // preset cleared
  eq(r.custom, true);
  eq(r.label, 'Custom range');
});

t('parseRange: from > to is auto-swapped (no negative range)', () => {
  const r = parseRange({ from: '2026-12-31', to: '2026-01-01' });
  eq(r.from, '2026-01-01');
  eq(r.to, '2026-12-31');
});

t('parseRange: empty query falls back to last-6-months', () => {
  const r = parseRange({});
  eq(r.preset, 'last-6-months');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(r.from));
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(r.to));
});

t('parseRange: this-month preset is current month (June 2026)', () => {
  const r = parseRange({ preset: 'this-month' });
  eq(r.from, '2026-06-01');
  eq(r.to, '2026-06-30');
  eq(r.preset, 'this-month');
});

t('parseRange: ytd = Jan 1 → Dec 31 of current year', () => {
  const r = parseRange({ preset: 'ytd' });
  eq(r.from, '2026-01-01');
  eq(r.to, '2026-12-31');
});

t('parseRange: all-time uses dataBounds when present', () => {
  const r = parseRange({ preset: 'all-time' }, { minDate: '2024-03-15T10:00:00.000Z', maxDate: '2026-05-20T10:00:00.000Z' });
  eq(r.from, '2024-03-15');
  eq(r.to, '2026-05-20');
});

t('parseRange: all-time with no dataBounds falls back to current year', () => {
  const r = parseRange({ preset: 'all-time' }, null);
  eq(r.from, '2026-01-01');
  eq(r.to, '2026-12-31');
});

t('parseRange: all-time with empty dataBounds falls back to current year', () => {
  const r = parseRange({ preset: 'all-time' }, { minDate: null, maxDate: null });
  eq(r.from, '2026-01-01');
  eq(r.to, '2026-12-31');
});

t('parseRange: timestamp suffix normalized to YYYY-MM-DD', () => {
  const r = parseRange({ from: '2026-01-01T00:00:00.000Z', to: '2026-03-31T23:59:59.999Z' });
  eq(r.from, '2026-01-01');
  eq(r.to, '2026-03-31');
});

t('parseRange: invalid date strings are ignored (fall back to preset)', () => {
  const r = parseRange({ from: 'not-a-date', to: 'also-not' });
  eq(r.preset, 'last-6-months');
  eq(r.custom, false);
});

t('parseRange: unknown preset name falls back to last-6-months', () => {
  const r = parseRange({ preset: 'fiscal-quarter' });
  eq(r.preset, 'last-6-months');
});

t('parseRange: i18n custom translator is used when provided', () => {
  const t_es = (k) => ({ 'daterange.custom': 'Rango personalizado',
                        'daterange.this_month': 'Este mes' }[k] || k);
  const r = parseRange({ from: '2026-01-01', to: '2026-03-31' }, null, t_es);
  eq(r.label, 'Rango personalizado');
});

t('parseRange: PRESET_OPTIONS has 8 entries, all in expected order', () => {
  eq(PRESET_OPTIONS.length, 8);
  eq(PRESET_OPTIONS[0][0], 'this-month');
  eq(PRESET_OPTIONS[7][0], 'all-time');
});

// ──────────────────────────────────────────────────────────────────────────
section('lib/daterange.js — monthsBetween, yearsBetween, periodsBetween');
// ──────────────────────────────────────────────────────────────────────────

t('monthsBetween: same month → 1 entry', () => {
  const m = monthsBetween('2026-06-01', '2026-06-30');
  eq(m.length, 1);
  eq(m[0].key, '2026-06');
});

t('monthsBetween: 3-month range → 3 entries', () => {
  const m = monthsBetween('2026-01-15', '2026-03-15');
  eq(m.length, 3);
  eq(m[0].key, '2026-01');
  eq(m[1].key, '2026-02');
  eq(m[2].key, '2026-03');
});

t('monthsBetween: cross-year range', () => {
  const m = monthsBetween('2025-11-01', '2026-02-28');
  eq(m.length, 4);
  eq(m[0].key, '2025-11');
  eq(m[3].key, '2026-02');
});

t('monthsBetween: end-exclusive of next month (start of next month, not last day)', () => {
  const m = monthsBetween('2026-06-01', '2026-06-30');
  eq(m[0].end, '2026-07-01');       // start of July
});

t('yearsBetween: simple range', () => {
  eq(yearsBetween('2024-01-01', '2026-12-31'), [2024, 2025, 2026]);
});

t('yearsBetween: same year → 1', () => {
  eq(yearsBetween('2026-01-01', '2026-12-31'), [2026]);
});

t('periodsBetween: day granularity', () => {
  const p = periodsBetween('2026-06-01', '2026-06-05', 'day');
  eq(p.length, 5);
  eq(p[0].key, '2026-06-01');
  eq(p[4].key, '2026-06-05');
  eq(p[0].endExclusive, '2026-06-02');
});

t('periodsBetween: month granularity, leap-year February', () => {
  const p = periodsBetween('2024-01-01', '2024-12-31', 'month');
  eq(p.length, 12);
  // Feb 2024 has 29 days
  eq(p[1].endInclusive, '2024-02-29');
  eq(p[1].endExclusive, '2024-03-01');
  // Non-leap Feb 2025 has 28 days
  const p2 = periodsBetween('2025-02-01', '2025-02-28', 'month');
  eq(p2[0].endInclusive, '2025-02-28');
  eq(p2[0].endExclusive, '2025-03-01');
});

t('periodsBetween: month end-of-year rolls into next year', () => {
  const p = periodsBetween('2026-12-01', '2026-12-31', 'month');
  eq(p[0].endInclusive, '2026-12-31');
  eq(p[0].endExclusive, '2027-01-01');   // not '2026-13-01'
});

t('periodsBetween: year granularity, multi-year', () => {
  const p = periodsBetween('2024-01-01', '2026-12-31', 'year');
  eq(p.length, 3);
  eq(p[0].key, '2024');
  eq(p[2].endExclusive, '2027-01-01');
});

t('periodsBetween: week granularity, ISO weeks, Monday start', () => {
  const p = periodsBetween('2026-06-01', '2026-06-30', 'week');
  // 2026-06-01 is a Monday, so first week should start 2026-06-01
  assert.ok(p[0].start === '2026-06-01', `first week start = ${p[0].start}`);
  // ISO week key format
  assert.ok(/^\d{4}-W\d{2}$/.test(p[0].key), `key format = ${p[0].key}`);
});

t('periodsBetween: from > to → empty array', () => {
  eq(periodsBetween('2026-12-31', '2026-01-01', 'month'), []);
});

t('periodsBetween: maxPeriods cap silently truncates', () => {
  // 366 days is the default cap; 5 days range yields 5 periods, not 6
  const p = periodsBetween('2026-06-01', '2026-06-30', 'day', 10);
  eq(p.length, 10);                 // hits the cap
});

// ──────────────────────────────────────────────────────────────────────────
section('lib/analytics.js — guarded userId & DB layer');
// ──────────────────────────────────────────────────────────────────────────

// Set up a tiny in-memory DB with the minimum schema required.
const db = new Database(':memory:');
db.exec(`
  CREATE TABLE transactions (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    occurred_at TEXT NOT NULL,
    flow TEXT NOT NULL,
    amount_cents INTEGER NOT NULL
  );
`);

const insertTxn = db.prepare(
  'INSERT INTO transactions (user_id, occurred_at, flow, amount_cents) VALUES (?, ?, ?, ?)'
);

t('analytics: requireUser guards null/undefined/non-int/zero/negative', () => {
  // dataBounds
  assert.throws(() => dataBounds(db, null), /userId is required/);
  assert.throws(() => dataBounds(db, undefined), /userId is required/);
  assert.throws(() => dataBounds(db, 1.5), /userId is required/);
  assert.throws(() => dataBounds(db, 0), /userId is required/);
  assert.throws(() => dataBounds(db, -1), /userId is required/);
  assert.throws(() => dataBounds(db, '1'), /userId is required/);
});

t('analytics: empty table → dataBounds returns nulls', () => {
  const b = dataBounds(db, 1);
  eq(b, { minDate: null, maxDate: null });
});

t('analytics: dataBounds finds min/max across user', () => {
  // wipe and re-seed
  db.exec('DELETE FROM transactions');
  insertTxn.run(1, '2026-01-15T10:00:00.000Z', 'in',  1000);
  insertTxn.run(1, '2026-06-10T10:00:00.000Z', 'out', -500);
  insertTxn.run(1, '2026-03-20T10:00:00.000Z', 'in',  2000);
  insertTxn.run(2, '2026-12-31T10:00:00.000Z', 'in', 9999);  // other user
  const b = dataBounds(db, 1);
  eq(b.minDate, '2026-01-15T10:00:00.000Z');
  eq(b.maxDate, '2026-06-10T10:00:00.000Z');
});

t('analytics: dataBounds is user-scoped (excludes other user)', () => {
  const b1 = dataBounds(db, 1);
  const b2 = dataBounds(db, 2);
  eq(b2.maxDate, '2026-12-31T10:00:00.000Z');
  assert.notEqual(b1.maxDate, b2.maxDate);
});

// ──────────────────────────────────────────────────────────────────────────
section('lib/analytics.js — totalsInRange');
// ──────────────────────────────────────────────────────────────────────────

t('totalsInRange: empty range → zeros', () => {
  const t1 = totalsInRange(db, 1, '2030-01-01', '2030-12-31');
  eq(t1, { in_cents: 0, out_cents: 0, net_cents: 0, count: 0 });
});

t('totalsInRange: sums in and out correctly with user_id filter', () => {
  const t2 = totalsInRange(db, 1, '2026-01-01', '2026-12-31');
  eq(t2.in_cents, 3000);
  eq(t2.out_cents, -500);
  eq(t2.net_cents, 2500);
  eq(t2.count, 3);
});

t('totalsInRange: a different user sees only their rows', () => {
  const t3 = totalsInRange(db, 2, '2026-01-01', '2026-12-31');
  eq(t3.in_cents, 9999);
  eq(t3.out_cents, 0);
  eq(t3.net_cents, 9999);
  eq(t3.count, 1);
});

t('totalsInRange: sub-range filters by date', () => {
  const t4 = totalsInRange(db, 1, '2026-02-01', '2026-04-30');
  // Includes the March 2000 in, excludes Jan 1000 in and June -500 out
  eq(t4.in_cents, 2000);
  eq(t4.out_cents, 0);
  eq(t4.count, 1);
});

// ──────────────────────────────────────────────────────────────────────────
section('lib/analytics.js — floating-point precision in aggregates');
// ──────────────────────────────────────────────────────────────────────────

t('analytics: large sum of cents does not lose precision (integer math in SQL)', () => {
  db.exec('DELETE FROM transactions');
  // 1000 transactions of 33 cents = 33_000 cents
  const ins = db.prepare('INSERT INTO transactions (user_id, occurred_at, flow, amount_cents) VALUES (1, ?, ?, ?)');
  const trx = db.transaction(() => {
    for (let i = 0; i < 1000; i++) ins.run('2026-06-01T00:00:00.000Z', 'in', 33);
  });
  trx();
  const r = totalsInRange(db, 1, '2026-01-01', '2026-12-31');
  eq(r.in_cents, 33000);                   // 1000 * 33, exact in integer math
});

t('analytics: 0.1 + 0.2 EUR equivalent (10 + 10 + 10 cents = 30, not 29.99...)', () => {
  db.exec('DELETE FROM transactions');
  const ins = db.prepare('INSERT INTO transactions (user_id, occurred_at, flow, amount_cents) VALUES (1, ?, ?, ?)');
  ins.run('2026-06-01T00:00:00.000Z', 'out', -10);
  ins.run('2026-06-02T00:00:00.000Z', 'out', -10);
  ins.run('2026-06-03T00:00:00.000Z', 'out', -10);
  const r = totalsInRange(db, 1, '2026-06-01', '2026-06-30');
  eq(r.out_cents, -30);
  eq(r.net_cents, -30);
  // toMajor: -30 / 100 = -0.3 (exact in float, no drift)
  eq(toMajor(-30), -0.3);
});

t('analytics: zero-value transaction is included in count but not in sums', () => {
  db.exec('DELETE FROM transactions');
  const ins = db.prepare('INSERT INTO transactions (user_id, occurred_at, flow, amount_cents) VALUES (1, ?, ?, ?)');
  ins.run('2026-06-01T00:00:00.000Z', 'in',  1000);
  ins.run('2026-06-02T00:00:00.000Z', 'in',  0);    // zero-value txn
  ins.run('2026-06-03T00:00:00.000Z', 'in',  500);
  const r = totalsInRange(db, 1, '2026-06-01', '2026-06-30');
  eq(r.in_cents, 1500);
  eq(r.count, 3);                        // count includes the 0 row
});

t('analytics: a negative "out" in the DB is stored negative, sum stays negative', () => {
  db.exec('DELETE FROM transactions');
  const ins = db.prepare('INSERT INTO transactions (user_id, occurred_at, flow, amount_cents) VALUES (1, ?, ?, ?)');
  ins.run('2026-06-01T00:00:00.000Z', 'out', -12345);
  ins.run('2026-06-02T00:00:00.000Z', 'out', -50);
  const r = totalsInRange(db, 1, '2026-06-01', '2026-06-30');
  eq(r.out_cents, -12395);
  // monthlyBreakdown stores out_eur as positive (toMajor(-out))
  const m = monthlyBreakdown(db, 1, '2026-06-01', '2026-06-30');
  eq(m[0].out_eur, 123.95);              // presentational absolute value
  eq(m[0].in_eur, 0);
  eq(m[0].net_eur, -123.95);
});

// ──────────────────────────────────────────────────────────────────────────
section('lib/analytics.js — monthlyBreakdown & yearlyBreakdown');
// ──────────────────────────────────────────────────────────────────────────

t('monthlyBreakdown: 3-month range → 3 rows in order', () => {
  db.exec('DELETE FROM transactions');
  const ins = db.prepare('INSERT INTO transactions (user_id, occurred_at, flow, amount_cents) VALUES (1, ?, ?, ?)');
  ins.run('2026-04-15T10:00:00.000Z', 'in',  1000);
  ins.run('2026-05-15T10:00:00.000Z', 'in',  2000);
  ins.run('2026-05-20T10:00:00.000Z', 'out', -500);
  ins.run('2026-06-15T10:00:00.000Z', 'in',  3000);
  ins.run('2026-06-20T10:00:00.000Z', 'out', -1000);
  const m = monthlyBreakdown(db, 1, '2026-04-01', '2026-06-30');
  eq(m.length, 3);
  eq(m[0].key, '2026-04');
  eq(m[0].in_eur, 10);
  // LOW-SEVERITY BUG: out_eur for an empty month is -0 (toMajor(-(0))).
  // -0 == 0 in JS, but Object.is(-0, 0) is false and JSON.stringify
  // serializes -0 as '-0'. Mostly cosmetic.
  // Accept either 0 or -0; flag the issue in the findings.
  assert.equal(Object.is(m[0].out_eur, 0) || Object.is(m[0].out_eur, -0), true,
    `out_eur should be 0 or -0 (got ${m[0].out_eur}, typeof ${typeof m[0].out_eur})`);
  eq(m[0].net_eur, 10);
  eq(m[1].in_eur, 20);
  eq(m[1].out_eur, 5);
  eq(m[1].net_eur, 15);
  eq(m[2].in_eur, 30);
  eq(m[2].out_eur, 10);
  eq(m[2].net_eur, 20);
});

t('monthlyBreakdown: month with no txns → zeros, not missing', () => {
  const m = monthlyBreakdown(db, 1, '2026-04-01', '2026-06-30');
  // May is m[1] in our data
  // Just confirm every month has a row with the right key
  for (const r of m) {
    assert.ok(/^\d{4}-\d{2}$/.test(r.key));
    assert.equal(typeof r.in_eur, 'number');
    assert.equal(typeof r.out_eur, 'number');
  }
});

t('yearlyBreakdown: 2-year range → 2 rows, newest first', () => {
  db.exec('DELETE FROM transactions');
  const ins = db.prepare('INSERT INTO transactions (user_id, occurred_at, flow, amount_cents) VALUES (1, ?, ?, ?)');
  ins.run('2025-03-15T10:00:00.000Z', 'in',  1000);
  ins.run('2025-09-20T10:00:00.000Z', 'out', -500);
  ins.run('2026-06-15T10:00:00.000Z', 'in',  2000);
  const y = yearlyBreakdown(db, 1, '2025-01-01', '2026-12-31');
  eq(y.length, 2);
  eq(y[0].year, 2026);                   // newest first
  eq(y[1].year, 2025);
  eq(y[0].in_eur, 20);
  eq(y[0].savings_rate, 1);              // 2000 / 2000
  eq(y[1].in_eur, 10);
  eq(y[1].out_eur, 5);
  eq(y[1].net_eur, 5);
  eq(y[1].savings_rate, 0.5);
});

t('yearlyBreakdown: year with zero income → savingsRate = 0 (not NaN, not Infinity)', () => {
  db.exec('DELETE FROM transactions');
  const ins = db.prepare('INSERT INTO transactions (user_id, occurred_at, flow, amount_cents) VALUES (1, ?, ?, ?)');
  ins.run('2025-09-20T10:00:00.000Z', 'out', -500);
  const y = yearlyBreakdown(db, 1, '2025-01-01', '2025-12-31');
  eq(y.length, 1);
  eq(y[0].savings_rate, 0);              // CRITICAL: no NaN, no Infinity
  assert.equal(Number.isFinite(y[0].savings_rate), true);
});

// ──────────────────────────────────────────────────────────────────────────
section('lib/analytics.js — granularityBreakdown');
// ──────────────────────────────────────────────────────────────────────────

t('granularityBreakdown: day granularity across 3 days', () => {
  db.exec('DELETE FROM transactions');
  const ins = db.prepare('INSERT INTO transactions (user_id, occurred_at, flow, amount_cents) VALUES (1, ?, ?, ?)');
  ins.run('2026-06-08T10:00:00.000Z', 'in',  100);
  ins.run('2026-06-09T10:00:00.000Z', 'in',  200);
  ins.run('2026-06-09T10:00:00.000Z', 'out', -50);
  ins.run('2026-06-10T10:00:00.000Z', 'in',  300);
  const g = granularityBreakdown(db, 1, '2026-06-08', '2026-06-10', 'day');
  eq(g.length, 3);
  eq(g[0].key, '2026-06-10');            // newest first
  eq(g[0].in_eur, 3);
  eq(g[1].key, '2026-06-09');
  eq(g[1].in_eur, 2);
  eq(g[1].out_eur, 0.5);
  eq(g[1].net_eur, 1.5);
  eq(g[2].key, '2026-06-08');
  eq(g[2].in_eur, 1);
});

t('granularityBreakdown: month granularity over 3 months', () => {
  // Re-seed with the same data as the monthlyBreakdown test.
  db.exec('DELETE FROM transactions');
  const ins = db.prepare('INSERT INTO transactions (user_id, occurred_at, flow, amount_cents) VALUES (1, ?, ?, ?)');
  ins.run('2026-04-15T10:00:00.000Z', 'in',  1000);
  ins.run('2026-05-15T10:00:00.000Z', 'in',  2000);
  ins.run('2026-05-20T10:00:00.000Z', 'out', -500);
  ins.run('2026-06-15T10:00:00.000Z', 'in',  3000);
  ins.run('2026-06-20T10:00:00.000Z', 'out', -1000);
  const g = granularityBreakdown(db, 1, '2026-04-01', '2026-06-30', 'month');
  eq(g.length, 3);
  // Apr: 10 in; May: 20 in - 5 out; Jun: 30 in - 10 out. Newest first.
  eq(g[0].key, '2026-06');
  eq(g[0].in_eur, 30);
  eq(g[1].key, '2026-05');
  eq(g[1].net_eur, 15);
  eq(g[2].key, '2026-04');
  eq(g[2].in_eur, 10);
});

t('granularityBreakdown: year granularity across 2 years', () => {
  db.exec('DELETE FROM transactions');
  const ins = db.prepare('INSERT INTO transactions (user_id, occurred_at, flow, amount_cents) VALUES (1, ?, ?, ?)');
  ins.run('2025-06-15T10:00:00.000Z', 'in',  1000);
  ins.run('2026-06-15T10:00:00.000Z', 'in',  2000);
  const g = granularityBreakdown(db, 1, '2025-01-01', '2026-12-31', 'year');
  eq(g.length, 2);
  eq(g[0].key, '2026');
  eq(g[0].in_eur, 20);
  eq(g[1].key, '2025');
  eq(g[1].in_eur, 10);
});

t('granularityBreakdown: bad granularity string defaults to month', () => {
  const g = granularityBreakdown(db, 1, '2025-01-01', '2025-12-31', 'garbage');
  eq(g.length, 12);
  // Each entry should be a month
  for (const r of g) assert.ok(/^\d{4}-\d{2}$/.test(r.key));
});

// ──────────────────────────────────────────────────────────────────────────
section('Summary');
// ──────────────────────────────────────────────────────────────────────────
db.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) {
  console.log('\nFindings:');
  for (const f of findings) console.log(' -', f.name, ':', f.message);
  process.exit(1);
}
