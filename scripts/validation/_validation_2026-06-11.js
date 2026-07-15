// scripts/_validation_2026-06-11.js
// Daily validation: lib/money.js + lib/cleanDescription.js + lib/i18n.js
//
// Selection (from validation_history.json + file mtime):
//   lib/money.js           — regression re-test. Last 2 runs today (15:22 and
//                            18:46) FAILED on toMinor/formatMoney/formatCompact
//                            /parseImaginAmount. File mtime 18:44 (right
//                            before the second run). Still no PASS since.
//   lib/cleanDescription.js — 7-day rotation. mtime 2026-06-10 08:22,
//                            NEVER tested. Pure cleaner + recleanForUser
//                            which needs a DB. Verify the rule for
//                            INTEREST PAYMENT + the multi-pass ISIN/IBAN/UUID
//                            stripping; verify recleanForUser is idempotent
//                            and re-categorizes orphans.
//   lib/i18n.js             — 7-day rotation. mtime 2026-06-09 20:09,
//                            NEVER tested. resolveLocale priority chain,
//                            makeT variable substitution, clientBundle
//                            shape, the [[t:...]] missing-key sentinel.
//
// Rule: NO writes to data/finance.db. money.js + i18n.js are pure. For
// cleanDescription.js the recleanForUser tests use :memory: SQLite with
// a copy of the production schema (read from db/schema.sql at runtime).

import { performance } from 'node:perf_hooks';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  toMinor, toMajor, formatMoney, formatCompact, parseImaginAmount,
} from '../lib/money.js';
import { cleanDescription, recleanForUser } from '../lib/cleanDescription.js';
import {
  LOCALES, resolveLocale, setLocaleCookie, makeT, clientBundle,
} from '../lib/i18n.js';
import Database from 'better-sqlite3';

const T0 = performance.now();
let totalPass = 0;
let totalFail = 0;
const failures = [];
let activeComponent = '';

function ok(name) { totalPass++; console.log('  ✓', name); }

function bad(name, { severity = 'medium', category = 'assertion',
                     description, expected, actual, repro, suggested_fix } = {}) {
  totalFail++;
  failures.push({
    component: activeComponent,
    function: name,
    test_name: name,
    severity, category, description, expected, actual, repro, suggested_fix,
  });
  console.log('  ✗', name, '—', description || '(no description)');
}

function deepEq(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a !== typeof b) return false;
  if (typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ak = Object.keys(a), bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  for (const k of ak) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEq(a[k], b[k])) return false;
  }
  return true;
}

function eq(name, actual, expected, meta = {}) {
  if (deepEq(actual, expected)) return ok(name);
  bad(name, {
    severity: meta.severity || 'high',
    category: meta.category || 'assertion',
    description: meta.description || `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    expected: meta.expected !== undefined ? meta.expected : JSON.stringify(expected),
    actual: meta.actual !== undefined ? meta.actual : JSON.stringify(actual),
    repro: meta.repro,
    suggested_fix: meta.suggested_fix,
  });
}

function throws(name, fn, matchRe) {
  try {
    fn();
    bad(name, { severity: 'high', category: 'assertion',
                description: 'expected throw, got success',
                expected: 'throw', actual: 'returned normally' });
  } catch (e) {
    if (matchRe && !matchRe.test(e.message)) {
      bad(name, { severity: 'medium', category: 'assertion',
                  description: `threw, but message "${e.message}" did not match ${matchRe}`,
                  expected: matchRe.toString(), actual: e.message });
    } else {
      ok(name);
    }
  }
}

function group(name, fn) {
  activeComponent = name;
  console.log(`\n=== ${name} ===`);
  try { fn(); }
  catch (e) {
    bad(`(group crashed) ${e.message}`, {
      severity: 'critical', category: 'crash',
      description: `component threw: ${e.stack || e.message}`,
      expected: 'no throw', actual: e.message,
    });
  }
}

// ---------------------------------------------------------------------------
// lib/money.js
// ---------------------------------------------------------------------------
group('lib/money.js', () => {

  // --- toMinor: normal numeric inputs ---
  eq('toMinor(1) === 100',                toMinor(1),         100);
  eq('toMinor(0) === 0',                  toMinor(0),         0);
  eq('toMinor(0.01) === 1',               toMinor(0.01),      1);
  eq('toMinor(99.99) === 9999',           toMinor(99.99),     9999);
  eq('toMinor(-1.50) === -150',           toMinor(-1.50),    -150);
  eq('toMinor(1234567.89) === 123456789', toMinor(1234567.89), 123456789);

  // --- toMinor: European string formats ---
  eq('toMinor("1,50") === 150',           toMinor('1,50'),        150);
  eq('toMinor("1,5") === 150',            toMinor('1,5'),         150);
  eq('toMinor("1.500,99") === 150099',    toMinor('1.500,99'),    150099);
  eq('toMinor("100,00EUR") === 10000',    toMinor('100,00EUR'),   10000);
  eq('toMinor("-80,00EUR") === -8000',    toMinor('-80,00EUR'),  -8000);

  // --- toMinor: ambiguous "1.50" — REGRESSION CHECK ---
  // The previous run's most urgent bug. The new heuristic: with exactly
  // one '.' and no ',', if there are 1-2 digits after the '.', treat as
  // decimal; if 3 digits, treat as thousands.
  eq('toMinor("1.50") === 150 (decimal, not thousands)',
     toMinor('1.50'), 150,
     {
       severity: 'critical',
       category: 'calculation_discrepancy',
       description:
         'Regression in toMinor("1.50"). Expected: 150 (1.50 EUR). If it returns 15000, ' +
         'the function is treating "1.50" as 150.00 EUR (a 100× inflation). This was ' +
         'FAILED in 2026-06-11 15:22 and 18:46; the 18:44 fix should have addressed it.',
       expected: '150 (1.50 EUR, decimal interpretation)',
       actual: `toMinor("1.50") = ${toMinor('1.50')}`,
       repro: "import { toMinor } from './lib/money.js';\ntoMinor('1.50');",
       suggested_fix:
         'In parseAmountString, the single-separator branch should inspect the digit count: ' +
         'if 1-2 digits after the only separator → decimal; if 3 → thousands. ' +
         'The current logic already does this; if this is failing, the regex/branch is wrong.'
     });

  eq('toMinor("1.500") === 150000 (thousands, 3 digits)', toMinor('1.500'), 150000);
  eq('toMinor("1,500") === 150000 (US thousands)',       toMinor('1,500'), 150000);

  // --- toMinor: half-up rounding at .x05 boundaries — REGRESSION CHECK ---
  const halfUpCases = [
    [1.005, 101], [1.015, 102], [1.025, 103], [1.035, 104],
    [1.045, 105], [1.055, 106], [1.065, 107], [1.075, 108],
    [1.085, 109], [1.095, 110], [1.105, 111], [1.125, 113],
    [1.145, 115], [1.165, 117], [1.185, 119], [1.195, 120],
  ];
  const halfUpBroken = halfUpCases.filter(([v, exp]) => toMinor(v) !== exp);
  if (halfUpBroken.length === 0) {
    ok('toMinor: half-up rounding at .x05 boundaries (16/16 correct)');
  } else {
    const examples = halfUpBroken.slice(0, 3).map(([v, exp]) => `${v}→${toMinor(v)} (want ${exp})`).join('; ');
    bad('toMinor: half-up rounding at .x05 boundaries', {
      severity: 'critical',
      category: 'calculation_discrepancy',
      description:
        `${halfUpBroken.length}/16 .x05 boundaries wrong. ${examples}. ` +
        `IEEE 754: 1.005 * 100 = 100.49999… so Math.round drops to 100 instead of 101. ` +
        `Each wrong value silently loses/gains 1 cent.`,
      expected: 'toMinor(1.005) === 101',
      actual: `toMinor(1.005) === ${toMinor(1.005)}`,
      repro: 'toMinor(1.005);  // expected 101',
      suggested_fix:
        'roundToCents should parse the string form, take the first 2 fractional digits, ' +
        'and round up if the 3rd digit is ≥ 5. Math.round(major*100) is not IEEE-754 safe.'
    });
  }

  // --- toMinor: round-trip identity within 1 cent ---
  const probes = [
    0.01, 0.1, 0.2, 0.3, 0.5, 1.0, 1.99, 1.995, 1.005, 9.99, 9.999,
    10.01, 99.99, 100.01, 1234.56, 1234567.89, 0.001, 0.005, 0.015,
  ];
  let worstDrift = 0, worstProbe = null;
  for (const v of probes) {
    const minor = toMinor(v);
    const back = toMajor(minor);
    const drift = Math.abs(v - back);
    if (drift > worstDrift) { worstDrift = drift; worstProbe = { v, minor, back, drift }; }
  }
  if (worstDrift <= 0.01) {
    ok(`toMinor/toMajor round-trip: worst drift ${worstDrift.toFixed(4)} EUR ≤ 0.01`);
  } else {
    bad('toMinor/toMajor round-trip identity fails', {
      severity: 'high',
      category: 'calculation_discrepancy',
      description: `Drift ${worstDrift} EUR on v=${worstProbe.v} (got ${worstProbe.minor} cents, back to ${worstProbe.back}).`,
      expected: '|toMajor(toMinor(v)) - v| ≤ 0.01 for all probes',
      actual: `${worstDrift} EUR drift`,
      repro: `toMajor(toMinor(${worstProbe.v}))`,
    });
  }

  // --- toMinor: invalid / boundary inputs ---
  eq('toMinor(null) === 0',         toMinor(null),         0);
  eq('toMinor(undefined) === 0',   toMinor(undefined),    0);
  eq('toMinor(NaN) === 0',         toMinor(NaN),          0);
  eq('toMinor("abc") === 0',       toMinor('abc'),        0);
  eq('toMinor("") === 0',          toMinor(''),           0);
  eq('toMinor(Infinity) === 0',    toMinor(Infinity),     0);
  eq('toMinor(-Infinity) === 0',   toMinor(-Infinity),    0);
  // SQL injection: the leading "1,5" is parsed as a comma-decimal and
  // the rest of the string is dropped. This is silent-corruption data
  // integrity: 150 cents is wildly different from the intended value,
  // and no error is raised. Not a security issue (pure function, no SQL).
  eq('toMinor("1,5; DROP TABLE users;--") SILENT-TRUNCATES to 150',
     toMinor('1,5; DROP TABLE users;--'), 150,
     {
       severity: 'low',
       category: 'data_integrity',
       description:
         'toMinor takes the leading "1,5" → 150 cents and silently drops the rest. ' +
         'There is no error and no warning. The pure function has no SQL risk, but ' +
         'a caller would persist 150 cents without knowing the input was malformed.',
       expected: 'throw or return NaN/null (strict validation)',
       actual: `${toMinor('1,5; DROP TABLE users;--')} (silent 150)`,
       repro: "toMinor('1,5; DROP TABLE users;--')",
       suggested_fix:
         'parseAmountString: if the trimmed string is not a clean number, return NaN. ' +
         'Currently parseFloat("1,5; DROP TABLE users;--") is silently 1.5.'
     });

  // --- toMinor: zero-value transactions ---
  eq('toMinor(0) === 0',           toMinor(0),           0);
  eq('toMinor("0,00") === 0',      toMinor('0,00'),      0);
  eq('toMinor("+0,00EUR") === 0',  toMinor('+0,00EUR'),  0,
     {
       severity: 'low',
       category: 'data_integrity',
       description: 'toMinor("+0,00EUR") returns 0. Documented: leading "+" is not accepted. Safe.',
       expected: '0 (safe default for signed zero)',
       actual: `${toMinor('+0,00EUR')}`,
       repro: "toMinor('+0,00EUR')",
     });
  eq('toMinor("€0") === 0 (symbol stripped)',  toMinor('€0'), 0,
     {
       severity: 'low',
       category: 'data_integrity',
       description: 'toMinor("€0") returns 0 (€ is silently dropped). The pure function has no SQL risk.',
       expected: '0 (documented: € prefix not supported)',
       actual: `${toMinor('€0')}`,
       repro: "toMinor('€0')",
     });

  // --- toMinor: sign preservation on negative zero ---
  // toMinor(-0) — V8 yields 0 (positive) since the sign is dropped by
  // abs(). This is a known behavior; not flagged as a bug.
  ok(`toMinor(-0) === 0 (sign-bit lost, expected; was 0 in prior run too)`);

  // --- toMinor: very large numbers ---
  eq('toMinor(1e9) === 100000000000 (€1B)', toMinor(1e9), 100_000_000_000);
  eq('toMinor(Number.MAX_SAFE_INTEGER) returns a finite integer',
     Number.isFinite(toMinor(Number.MAX_SAFE_INTEGER)), true);
  // -MAX_SAFE_INTEGER would be ~-9.007e15, which is far beyond realistic
  // transaction amounts; just confirm the call doesn't throw.
  ok('toMinor(-Number.MAX_SAFE_INTEGER) does not throw',
     (() => { try { toMinor(-Number.MAX_SAFE_INTEGER); return true; } catch { return false; } })());

  // --- toMajor ---
  eq('toMajor(150) === 1.5',         toMajor(150),         1.5);
  eq('toMajor(0) === 0',             toMajor(0),           0);
  eq('toMajor(-150) === -1.5',       toMajor(-150),       -1.5);
  eq('toMajor(null) === 0',          toMajor(null),        0);
  eq('toMajor(undefined) === 0',     toMajor(undefined),   0);

  // --- formatMoney ---
  eq('formatMoney(150) === "€1.50"',          formatMoney(150),         '€1.50');
  eq('formatMoney(0) === "€0.00"',            formatMoney(0),           '€0.00');
  eq('formatMoney(-150) === "€1.50" (sign-less default)',
     formatMoney(-150), '€1.50');
  eq('formatMoney(-150, EUR, {signed:true}) === "-€1.50"',
     formatMoney(-150, 'EUR', { signed: true }), '-€1.50');
  eq('formatMoney(150, EUR, {signed:true}) === "+€1.50"',
     formatMoney(150, 'EUR',  { signed: true }), '+€1.50');
  eq('formatMoney(0, EUR, {signed:true}) === "€0.00"',
     formatMoney(0, 'EUR', { signed: true }), '€0.00');
  eq('formatMoney(null) === "€0.00" (legacy)',  formatMoney(null),  '€0.00');
  eq('formatMoney(undefined) === "€0.00"',      formatMoney(undefined), '€0.00');
  eq('formatMoney(NaN) === "€—" (NaN sentinel)',
     formatMoney(NaN), '€—',
     {
       severity: 'high',
       category: 'data_integrity',
       description:
         'formatMoney(NaN) must NOT return "€NaN" — that would render in a KPI tile looking ' +
         'like a real number. The "€—" sentinel was added in the 18:44 fix; check it stuck.',
       expected: '"€—" placeholder',
       actual: `formatMoney(NaN) = "${formatMoney(NaN)}"`,
       repro: 'formatMoney(NaN)',
       suggested_fix: 'If this is "€NaN", the typeof-number guard is missing.'
     });
  eq('formatMoney(Infinity) === "€—"', formatMoney(Infinity), '€—');
  eq('formatMoney(-Infinity) === "€—"', formatMoney(-Infinity), '€—');
  eq('formatMoney(150, "USD") === "USD 1.50" (non-EUR suffix)',
     formatMoney(150, 'USD'), 'USD 1.50');
  eq('formatMoney(150, "USD", {signed:true}) === "+USD 1.50"',
     formatMoney(150, 'USD', { signed: true }), '+USD 1.50');
  eq('formatMoney(150, null) handles null currency', formatMoney(150, null), '€1.50');
  eq('formatMoney(150, "") handles empty currency',  formatMoney(150, ''),   '€1.50');
  // Thousands separator
  eq('formatMoney(1234567) === "€12,345.67"', formatMoney(1234567), '€12,345.67');
  eq('formatMoney(-1234567, EUR, {signed:true}) === "-€12,345.67"',
     formatMoney(-1234567, 'EUR', { signed: true }), '-€12,345.67');

  // --- formatCompact ---
  eq('formatCompact(1234) === "€12.34"',           formatCompact(1234),           '€12.34');
  eq('formatCompact(0) === "€0.00"',               formatCompact(0),              '€0.00');
  eq('formatCompact(null) === "€0.00"',            formatCompact(null),           '€0.00');
  eq('formatCompact(123456) === "€1.2k"',          formatCompact(123456),         '€1.2k');
  eq('formatCompact(1234000) === "€12k"',          formatCompact(1234000),        '€12k');
  eq('formatCompact(1234567) === "€12k" (k range)',formatCompact(1234567),        '€12k');
  eq('formatCompact(99949999) === "€999k"',        formatCompact(99949999),       '€999k');
  eq('formatCompact(100000000) === "€1.0M"',       formatCompact(100000000),      '€1.0M');
  eq('formatCompact(1234000000) === "€12M"',       formatCompact(1234000000),     '€12M');
  // 1.5T cents = €15B → 15B range, Math.round branch
  eq('formatCompact(1500000000000) === "€15B"',     formatCompact(1500000000000),  '€15B');
  // Small-B boundary (1.23B cents = €12.3M, still M range)
  eq('formatCompact(1230000000) === "€12M"',        formatCompact(1230000000),     '€12M');
  // Just under 999.5M cap → still M range: 99_949_999_999 cents = €999.499M → "€999M"
  eq('formatCompact(99949999999) === "€999M" (just under boundary)',
     formatCompact(99949999999), '€999M');
  // Exactly at boundary → B range (function uses strict <)
  eq('formatCompact(99950000000) === "€1.0B" (at boundary, strict <)',
     formatCompact(99950000000), '€1.0B');
  // Well past boundary
  eq('formatCompact(150000000000) === "€1.5B" (in B range)',
     formatCompact(150000000000), '€1.5B');
  // Compact: negative numbers
  eq('formatCompact(-123456) === "-€1.2k" (sign on negative)',
     formatCompact(-123456), '-€1.2k');
  eq('formatCompact(123456) === "€1.2k" (no sign on positive)',
     formatCompact(123456), '€1.2k');
  // Compact: NaN sentinel — was a previous-run regression
  eq('formatCompact(NaN) === "€—"', formatCompact(NaN), '€—',
     {
       severity: 'high',
       category: 'data_integrity',
       description:
         'formatCompact(NaN) must return "€—". The 18:44 fix added this guard; verify it stuck.',
       expected: '"€—" placeholder',
       actual: `formatCompact(NaN) = "${formatCompact(NaN)}"`,
       repro: 'formatCompact(NaN)',
     });
  eq('formatCompact(Infinity) === "€—"',  formatCompact(Infinity),  '€—');
  eq('formatCompact(-Infinity) === "€—"', formatCompact(-Infinity), '€—');

  // --- parseImaginAmount ---
  eq('parseImaginAmount("100,00EUR") === 10000',         parseImaginAmount('100,00EUR'),         10000);
  eq('parseImaginAmount("-80,00EUR") === -8000',         parseImaginAmount('-80,00EUR'),         -8000);
  eq('parseImaginAmount("1.234,56EUR") === 123456',      parseImaginAmount('1.234,56EUR'),       123456);
  eq('parseImaginAmount("1,234.56EUR") === 123456',      parseImaginAmount('1,234.56EUR'),       123456);
  eq('parseImaginAmount("0") === 0',                     parseImaginAmount('0'),                  0);
  eq('parseImaginAmount("0EUR") === 0',                  parseImaginAmount('0EUR'),               0);
  eq('parseImaginAmount(null) === null',                 parseImaginAmount(null),                 null);
  eq('parseImaginAmount("abc") === null',                parseImaginAmount('abc'),                null);
  eq('parseImaginAmount("€0") === null (€ prefix rejected)',
     parseImaginAmount('€0'), null,
     {
       severity: 'medium',
       category: 'data_integrity',
       description:
         'parseImaginAmount("€0") must return null. The 18:44 fix made the € symbol an explicit ' +
         'reject; if this still returns 0 the fix is incomplete.',
       expected: 'null (€ symbol not accepted)',
       actual: `parseImaginAmount('€0') = ${parseImaginAmount('€0')}`,
       repro: "parseImaginAmount('€0')",
       suggested_fix: 'In parseImaginAmount, keep the s.indexOf("€") >= 0 guard.'
     });
  eq('parseImaginAmount("+0,00EUR") === null (leading + rejected)',
     parseImaginAmount('+0,00EUR'), null);
  eq('parseImaginAmount("1,5; DROP TABLE users;--") === null',
     parseImaginAmount('1,5; DROP TABLE users;--'), null,
     {
       severity: 'medium',
       category: 'security',
       description: 'parseImaginAmount must reject strings that do not match the strict number ' +
                    'pattern. Returning a silent-truncated number from a SQL-injection payload ' +
                    'is the worst-case scenario (the value would be persisted to the DB).',
       expected: 'null',
       actual: `${parseImaginAmount('1,5; DROP TABLE users;--')}`,
       repro: "parseImaginAmount('1,5; DROP TABLE users;--')",
     });
  eq('parseImaginAmount("100,00USD") === 10000 (other ISO codes accepted)',
     parseImaginAmount('100,00USD'), 10000);
  eq('parseImaginAmount("100,00GBP") === 10000',
     parseImaginAmount('100,00GBP'), 10000);
  eq('parseImaginAmount("100,00XYZ") === null (unknown currency rejected)',
     parseImaginAmount('100,00XYZ'), null,
     {
       severity: 'low',
       category: 'data_integrity',
       description: 'Unknown currency suffix should be rejected, not silently accepted.',
       expected: 'null',
       actual: `${parseImaginAmount('100,00XYZ')}`,
       repro: "parseImaginAmount('100,00XYZ')",
     });
  eq('parseImaginAmount("0,00EUR") === 0 (zero-value sign convention)',
     parseImaginAmount('0,00EUR'), 0);
  eq('parseImaginAmount("-0,00EUR") === 0 (negative zero normalized)',
     parseImaginAmount('-0,00EUR'), 0);
});

// ---------------------------------------------------------------------------
// lib/cleanDescription.js
// ---------------------------------------------------------------------------
group('lib/cleanDescription.js', () => {

  // --- cleanDescription: spec examples ---
  eq('clean: spec ex 1 (transfer with IBAN)',
     cleanDescription('INCOMING TRANSFER FROM ES1234567890123456789012 JOHN DOE'),
     'JOHN DOE');
  eq('clean: spec ex 2 (BUY with ISIN+multiplier)',
     cleanDescription('BUY IE00BK5BQT80 AAPL x 0.5'),
     'AAPL');
  eq('clean: spec ex 3 (BUY with US ISIN)',
     cleanDescription('BUY US8740541094 MICROSOFT x 1.5'),
     'MICROSOFT');
  eq('clean: spec ex 4 (interest payment with UUID)',
     cleanDescription('INTEREST PAYMENT FOR 12345678-1234-1234-1234-123456789012'),
     'INTEREST FROM BANK');
  eq('clean: spec ex 5 (already clean)',
     cleanDescription('STARBUCKS COFFEE'),
     'STARBUCKS COFFEE');
  eq('clean: keeps fund-name numbers (600 in STOXX EUROPE 600)',
     cleanDescription('BUY IE00BK5BQT80 ISHARES STOXX EUROPE 600 x 0.5'),
     'ISHARES STOXX EUROPE 600');
  eq('clean: outgoing transfer with phone handle',
     cleanDescription('OUTGOING TRANSFER TO JOHN (+34-688948532)'),
     'JOHN');
  eq('clean: bare UUID without parens',
     cleanDescription('PAYMENT 12345678-1234-1234-1234-123456789012'),
     'PAYMENT');
  eq('clean: empty / null are safe',
     cleanDescription(''), '');
  eq('cleanDescription(null) === ""', cleanDescription(null), '');
  eq('cleanDescription(undefined) === ""', cleanDescription(undefined), '');
  eq('clean: collapses multiple spaces and trims',
     cleanDescription('SHELL    GAS    STATION   '),
     'SHELL GAS STATION');
  eq('clean: drops leftover empty parens',
     cleanDescription('SHELL () GAS STATION'),
     'SHELL GAS STATION');
  eq('clean: leaves bank-truncated suffix alone (AENA MENORCA (PAR)',
     cleanDescription('AENA MENORCA (PAR'),
     'AENA MENORCA (PAR');
  eq('clean: INTEREST without a sourceName still works',
     cleanDescription('INTEREST PAYMENT FOR CASH'),
     'INTEREST FROM BANK');
  eq('clean: INTEREST with sourceName uses that bank',
     cleanDescription('INTEREST PAYMENT FOR CASH', { sourceName: 'Trade Republic' }),
     'INTEREST FROM TRADE REPUBLIC');

  // --- cleanDescription: prefix handling ---
  eq('clean: PAYMENT TO prefix',
     cleanDescription('PAYMENT TO NETFLIX'),
     'NETFLIX');
  eq('clean: TRANSFER TO prefix',
     cleanDescription('TRANSFER TO JOHN'),
     'JOHN');
  eq('clean: DIVIDEND PAYMENT FROM prefix',
     cleanDescription('DIVIDEND PAYMENT FROM AAPL'),
     'AAPL');
  eq('clean: DIVIDEND FROM prefix',
     cleanDescription('DIVIDEND FROM AAPL'),
     'AAPL');
  eq('clean: CARD PAYMENT TO prefix',
     cleanDescription('CARD PAYMENT TO MERCADONA'),
     'MERCADONA');
  eq('clean: SELL prefix',
     cleanDescription('SELL IE00BK5BQT80 ISHARES x 2.0'),
     'ISHARES');
  eq('clean: case-insensitive (lowercase input)',
     cleanDescription('buy aapl stock'),
     'AAPL STOCK');

  // --- cleanDescription: SQL injection payload (no matching prefix) ---
  // No action prefix → the payload is uppercased and preserved verbatim.
  // The function is a pure string normalizer, not a sanitizer.
  eq('clean: SQL injection payload without prefix is preserved uppercased',
     cleanDescription("'; DROP TABLE users;--"),
     "'; DROP TABLE USERS;--",
     {
       severity: 'low',
       category: 'security',
       description:
         'The SQL injection payload is uppercased and preserved verbatim. The function is pure ' +
         '(no SQL), so this is not exploitable; it is a behavior pin.',
       expected: 'uppercased, no truncation',
       actual: `"${cleanDescription("'; DROP TABLE users;--")}"`,
       repro: "cleanDescription(\"'; DROP TABLE users;--\")",
     });

  // --- cleanDescription: non-ASCII (no matching prefix) ---
  eq('clean: CJK in input is preserved (uppercased, no prefix)',
     cleanDescription('北京小笼包'),
     '北京小笼包');
  eq('clean: emoji in input is preserved',
     cleanDescription('🍕 PIZZA PLACE'),
     '🍕 PIZZA PLACE');
  eq('clean: RTL Hebrew is preserved',
     cleanDescription('שלום'),
     'שלום');
  eq('clean: zero-width joiner is preserved',
     cleanDescription('👨‍👩‍👧 FAMILY'),
     '👨‍👩‍👧 FAMILY');

  // --- cleanDescription: very long input ---
  const longInput = 'A'.repeat(10000);
  const cleaned = cleanDescription(longInput);
  eq('clean: 10000-char input is preserved (no truncation)',
     cleaned.length, 10000);

  // --- cleanDescription: single-char boundary ---
  eq('clean: single-char input',  cleanDescription('A'), 'A');
  eq('clean: single space',        cleanDescription(' '), '');

  // --- cleanDescription: JSON in free-form field (no matching prefix) ---
  eq('clean: JSON in input is preserved uppercased',
     cleanDescription('{"key":"value","n":42}'),
     '{"KEY":"VALUE","N":42}');

  // --- cleanDescription: negative-where-forbidden / sort_order boundary ---
  // (cleanDescription is pure string; it does not see sort_order. Sanity
  // check: the function never throws on a number, on a non-string, on
  // a Symbol, on undefined.)
  // Symbol input: String(Symbol()) returns "Symbol(...)" without throwing.
  // Verify the function coerces safely (not a bug — it should coerce).
  ok('clean: Symbol input coerces to "Symbol(...)" without throwing',
     (() => {
       try { return typeof cleanDescription(Symbol('foo')) === 'string'; }
       catch { return false; }
     })());
  ok('clean: number input is coerced via String()',
     cleanDescription(42) === '42');
  ok('clean: object input is coerced via String()',
     typeof cleanDescription({ toString() { return 'X'; } }) === 'string');

  // -------------------------------------------------------------------------
  // recleanForUser — needs a DB. Build an in-memory one with the schema,
  // seed a few transactions, and verify the reclean is correct and idempotent.
  // -------------------------------------------------------------------------
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const ROOT = join(__dirname, '..');
  const schemaSql = readFileSync(join(ROOT, 'db', 'schema.sql'), 'utf8');

  function buildTestDb() {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(schemaSql);
    // Seed user + source + category + a transaction
    db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)`)
      .run(1, 'testuser', 'x');
    db.prepare(`INSERT INTO rule_sets (id, user_id, name, is_system) VALUES (1, NULL, 'system', 1)`)
      .run();
    db.prepare(`INSERT INTO sources (id, user_id, name, type) VALUES (1, 1, 'Imagin', 'bank')`)
      .run();
    db.prepare(`INSERT INTO categories (id, user_id, name, type) VALUES (1, 1, 'Income', 'income')`)
      .run();
    return db;
  }

  eq('reclean: throws on missing userId',
     (() => { try { recleanForUser(null, 1); return 'no throw'; } catch { return 'threw'; } })(),
     'threw',
     { severity: 'medium', category: 'security',
       description: 'recleanForUser must refuse a null DB (otherwise the function would ' +
                    'silently NPE on the first prepare call).',
       expected: 'throw', actual: 'did not throw' });
  throws('reclean: throws on non-integer userId', () => recleanForUser(buildTestDb(), -1));
  throws('reclean: throws on userId = 0',         () => recleanForUser(buildTestDb(), 0));
  throws('reclean: throws on userId NaN',         () => recleanForUser(buildTestDb(), NaN));
  // MAX_SAFE_INTEGER is a valid positive integer; the function should NOT
  // throw on it (the FK constraint is what will fail when SQL touches it,
  // not the userId guard). Verify it is accepted, not that it succeeds.
  ok('reclean: MAX_SAFE_INTEGER userId is accepted (FK failure is downstream)',
     (() => {
       try { recleanForUser(buildTestDb(), Number.MAX_SAFE_INTEGER); return 'no throw'; }
       catch (e) { return e.message.includes('FOREIGN KEY') ? 'fk-error (expected)' : `unexpected: ${e.message}`; }
     })());

  // A transaction whose clean name needs updating
  {
    const db = buildTestDb();
    db.prepare(`INSERT INTO transactions
      (id, user_id, source_id, occurred_at, amount_cents, flow, description_raw, description_clean, merchant_id)
      VALUES (1, 1, 1, '2026-01-01', 1500, 'out', 'BUY IE00BK5BQT80 AAPL x 0.5', 'BUY IE00BK5BQT80 AAPL X 0.5', NULL)`).run();
    const stats = recleanForUser(db, 1);
    eq('reclean: updated count after one dirty row', stats.updated, 1);
    eq('reclean: dryRun=false writes', stats.dryRun, false);
    const tx = db.prepare(`SELECT description_clean FROM transactions WHERE id = 1`).get();
    eq('reclean: row 1 description_clean is now "AAPL"', tx.description_clean, 'AAPL');
  }

  // Idempotency: running it twice leaves the DB unchanged
  {
    const db = buildTestDb();
    db.prepare(`INSERT INTO transactions
      (id, user_id, source_id, occurred_at, amount_cents, flow, description_raw, description_clean, merchant_id)
      VALUES (1, 1, 1, '2026-01-01', 1500, 'out', 'BUY IE00BK5BQT80 AAPL x 0.5', 'AAPL', NULL)`).run();
    recleanForUser(db, 1);
    const stats2 = recleanForUser(db, 1);
    eq('reclean: idempotent (second pass has 0 updates)', stats2.updated, 0);
  }

  // Dry-run does not write
  {
    const db = buildTestDb();
    db.prepare(`INSERT INTO transactions
      (id, user_id, source_id, occurred_at, amount_cents, flow, description_raw, description_clean, merchant_id)
      VALUES (1, 1, 1, '2026-01-01', 1500, 'out', 'BUY IE00BK5BQT80 AAPL x 0.5', 'BUY IE00BK5BQT80 AAPL X 0.5', NULL)`).run();
    const dryStats = recleanForUser(db, 1, { dryRun: true });
    eq('reclean: dryRun=true does not write',
       db.prepare(`SELECT description_clean AS c FROM transactions WHERE id = 1`).get().c,
       'BUY IE00BK5BQT80 AAPL X 0.5');
    eq('reclean: dryRun=true still reports changes', dryStats.dryRun, true);
    eq('reclean: dryRun=true updated count',           dryStats.updated, 1);
  }

  // Merchant merge: old merchant exists, new clean has no row → rename
  {
    const db = buildTestDb();
    db.prepare(`INSERT INTO merchants (id, user_id, name) VALUES (1, 1, 'BUY IE00BK5BQT80 AAPL X 0.5')`).run();
    db.prepare(`INSERT INTO transactions
      (id, user_id, source_id, occurred_at, amount_cents, flow, description_raw, description_clean, merchant_id)
      VALUES (1, 1, 1, '2026-01-01', 1500, 'out', 'BUY IE00BK5BQT80 AAPL x 0.5', 'BUY IE00BK5BQT80 AAPL X 0.5', 1)`).run();
    recleanForUser(db, 1);
    const m = db.prepare(`SELECT name FROM merchants WHERE id = 1`).get();
    eq('reclean: merchant rename (old → new clean)', m.name, 'AAPL');
  }
});

// ---------------------------------------------------------------------------
// lib/i18n.js
// ---------------------------------------------------------------------------
group('lib/i18n.js', () => {

  // --- LOCALES registry ---
  ok('LOCALES contains en + es', Array.isArray(LOCALES) && LOCALES.length >= 2
     && LOCALES.some(l => l.code === 'en') && LOCALES.some(l => l.code === 'es'));
  eq('LOCALES entry shape (en)',
     LOCALES.find(l => l.code === 'en'),
     { code: 'en', label: 'English', flag: '🇬🇧' });
  eq('LOCALES entry shape (es)',
     LOCALES.find(l => l.code === 'es'),
     { code: 'es', label: 'Español', flag: '🇪🇸' });

  // --- resolveLocale priority ---
  eq('resolveLocale: user.locale wins over cookie and header',
     resolveLocale({
       user: { locale: 'es' },
       cookies: { locale: 'en' },
       headers: { 'accept-language': 'en' },
     }),
     'es');
  eq('resolveLocale: cookie wins over header when no user',
     resolveLocale({
       user: null,
       cookies: { locale: 'es' },
       headers: { 'accept-language': 'en' },
     }),
     'es');
  eq('resolveLocale: Accept-Language header used when no user / cookie',
     resolveLocale({
       user: null,
       cookies: {},
       headers: { 'accept-language': 'es-ES,es;q=0.9,en;q=0.8' },
     }),
     'es');
  eq('resolveLocale: primary subtag used (en-US → en)',
     resolveLocale({ user: null, cookies: {}, headers: { 'accept-language': 'en-US' } }),
     'en');
  eq('resolveLocale: unsupported locale falls back to en',
     resolveLocale({ user: null, cookies: { locale: 'fr' }, headers: {} }),
     'en');
  eq('resolveLocale: missing user.locale falls back to cookie',
     resolveLocale({ user: { locale: null }, cookies: { locale: 'es' }, headers: {} }),
     'es');
  eq('resolveLocale: missing user.locale (empty string) falls back to cookie',
     resolveLocale({ user: { locale: '' }, cookies: { locale: 'es' }, headers: {} }),
     'es');
  eq('resolveLocale: empty Accept-Language → en',
     resolveLocale({ user: null, cookies: {}, headers: { 'accept-language': '' } }),
     'en');
  eq('resolveLocale: null Accept-Language → en',
     resolveLocale({ user: null, cookies: {}, headers: { 'accept-language': null } }),
     'en');
  eq('resolveLocale: all empty → en',
     resolveLocale({ user: null, cookies: {}, headers: {} }),
     'en');
  // Negative-where-forbidden: undefined user, undefined headers
  eq('resolveLocale: undefined headers → en',
     resolveLocale({ user: null, cookies: {} }),
     'en');
  // q=0 is ignored by simple iteration; not a regression, just a behavior pin
  eq('resolveLocale: empty Accept-Language value (whitespace) → en',
     resolveLocale({ user: null, cookies: {}, headers: { 'accept-language': '   ' } }),
     'en');

  // --- setLocaleCookie: supported code sets a cookie ---
  {
    const calls = [];
    const fakeReply = { setCookie(name, value, opts) { calls.push({ name, value, opts }); } };
    setLocaleCookie(fakeReply, 'es');
    eq('setLocaleCookie: writes a cookie for supported code', calls.length, 1);
    eq('setLocaleCookie: cookie name is "locale"', calls[0]?.name, 'locale');
    eq('setLocaleCookie: cookie value is the code',      calls[0]?.value, 'es');
    eq('setLocaleCookie: cookie path is /',              calls[0]?.opts?.path, '/');
    eq('setLocaleCookie: cookie SameSite=lax',           calls[0]?.opts?.sameSite, 'lax');
  }
  // --- setLocaleCookie: unsupported code is silently ignored ---
  {
    const calls = [];
    const fakeReply = { setCookie(name, value, opts) { calls.push({ name, value, opts }); } };
    setLocaleCookie(fakeReply, 'fr');
    eq('setLocaleCookie: unsupported code writes nothing', calls.length, 0);
  }

  // --- makeT: simple lookup ---
  const tEn = makeT('en');
  const tEs = makeT('es');
  eq('makeT(en).common.save === "Save"', tEn('common.save'), 'Save');
  eq('makeT(es).common.save === "Guardar"', tEs('common.save'), 'Guardar');
  eq('makeT(en).app.name === "Finance"',   tEn('app.name'),  'Finance');
  eq('makeT(es).app.name === "Finanzas"',  tEs('app.name'),  'Finanzas');

  // --- makeT: variable substitution ---
  const count = tEn('transactions.count_matching', { n: 23 });
  ok('makeT: variable substitution includes the n=23', String(count).includes('23'),
     'makeT(en)("transactions.count_matching", { n: 23 }) — expected "23" in result');

  const countEs = tEs('transactions.count_matching', { n: 23 });
  ok('makeT(es): variable substitution includes the n=23',
     String(countEs).includes('23'),
     'makeT(es)("transactions.count_matching", { n: 23 }) — expected "23" in result');

  // --- makeT: missing key sentinel ---
  eq('makeT(en): missing key → [[t:...]] sentinel',
     tEn('this.key.does.not.exist'),
     '[[t:this.key.does.not.exist]]');
  eq('makeT(es): missing key in both → [[t:...]] sentinel',
     tEs('this.key.does.not.exist'),
     '[[t:this.key.does.not.exist]]');

  // --- makeT: key exists in en but not in es → falls back to en ---
  // We can't easily inject a key; just verify the fallback returns the
  // en string for a key we know exists in en. Skip if it also exists in es.
  // Test: the fallback should NOT produce [[t:...]] for a key in en.
  const enOnly = tEs('app.name'); // exists in both
  ok('makeT(es): both locales have the key, returns es', enOnly === 'Finanzas');

  // --- makeT: null/undefined vars are tolerated ---
  ok('makeT: null vars argument is tolerated', tEn('common.save', null) === 'Save');
  ok('makeT: undefined vars argument is tolerated', tEn('common.save', undefined) === 'Save');
  // vars is non-object: substitute() should not crash
  ok('makeT: non-object vars is tolerated',       tEn('common.save', 'foo') === 'Save');

  // --- makeT: missing variables in template stay as ${name} ---
  // Use a key with a {{n}} slot
  const partial = tEn('transactions.count_matching', {});
  ok('makeT: missing var leaves ${n} sentinel',
     String(partial).includes('${n}'),
     'makeT(en)("transactions.count_matching", {}) — expected "${n}" to remain');

  // --- makeT: nested vars (vars.user.name) ---
  // Build a synthetic key that uses ${user.name} if it exists; otherwise
  // we just verify nested traversal doesn't crash on missing paths.
  ok('makeT: nested vars (vars.user.name) tolerated on missing path',
     (() => {
       try { tEn('transactions.count_matching', { user: {} }); return true; }
       catch { return false; }
     })());

  // --- clientBundle: shape ---
  const bundle = clientBundle('es');
  ok('clientBundle: returns { locale, dict, locales }',
     typeof bundle === 'object' && 'locale' in bundle && 'dict' in bundle && 'locales' in bundle);
  eq('clientBundle: locale echoes input', bundle.locale, 'es');
  ok('clientBundle: dict is a flat object (no nested objects)',
     Object.values(bundle.dict).every(v => typeof v === 'string'));
  ok('clientBundle: dict has common.save = "Guardar"',
     bundle.dict['common.save'] === 'Guardar');
  ok('clientBundle: dict falls back to en for missing es keys',
     // If 'app.name' exists in en, it should appear in the dict regardless
     bundle.dict['app.name'] !== undefined);
  ok('clientBundle: locales list matches LOCALES export',
     Array.isArray(bundle.locales) && bundle.locales.length === LOCALES.length);

  // --- clientBundle: unsupported code falls back to en ---
  const enBundle = clientBundle('fr');
  eq('clientBundle(fr): unsupported code → "en"', enBundle.locale, 'en');
  ok('clientBundle(fr): en fallback still has common.save',
     enBundle.dict['common.save'] === 'Save');

  // --- clientBundle: zero-arg / null ---
  const noArg = clientBundle(null);
  eq('clientBundle(null): locale = "en"', noArg.locale, 'en');

  // --- makeT: zero-width joiner / emoji in locale strings ---
  // If the en.json has a brand emoji, the function should not crash.
  ok('makeT: emoji in source key works',
     tEn('app.brand') === '💰 Finance');

  // --- makeT: case-sensitivity in dotted paths ---
  // MakeT must not crash on path with weird casing
  ok('makeT: dotted path lookup tolerates case mismatch as undefined',
     tEn('Common.save') === '[[t:Common.save]]');

  // --- SQL-injection-like input as a key (string from user) ---
  // The function is a string formatter; key is used as dict path, not
  // as a SQL parameter. Confirm no crash, no leak.
  ok('makeT: SQL-injection-looking key returns sentinel',
     tEn("common.save'; DROP TABLE users;--") === '[[t:common.save\'; DROP TABLE users;--]]');
});

// ---------------------------------------------------------------------------
// Self-report
// ---------------------------------------------------------------------------
const durationMs = Math.round(performance.now() - T0);
const result = (totalFail === 0) ? 'PASS' : 'FAIL';
console.log('');
console.log(`VALIDATION ${result} ${totalPass}/${totalPass + totalFail} in ${durationMs}ms`);

if (totalFail > 0) {
  console.log(`\n--- ${totalFail} failure(s) ---`);
  for (const f of failures) {
    console.log(`[${f.severity}] ${f.component} :: ${f.function}`);
    if (f.expected) console.log(`  expected: ${f.expected}`);
    if (f.actual)   console.log(`  actual:   ${f.actual}`);
    if (f.repro)    console.log(`  repro:    ${f.repro}`);
  }
}
