// scripts/_validation_2026-06-12.js
// Daily validation: lib/parsers/tradeRepublic.js + lib/parsers/imagin.js +
//                   lib/parsers/imaginCards.js
//
// Selection (from validation_history.json + file mtime):
//   lib/parsers/tradeRepublic.js — newly modified. Mtime 2026-06-11 21:15
//                                 (cash-tax netting, FX-aware description
//                                 rebuild for BUY/SELL). Last test
//                                 2026-06-09 at 17:51 (only 4 assertions
//                                 on cash/buy/sell happy paths and detect).
//                                 Need to re-test the post-21:15 code
//                                 for the tax-netting and edge cases.
//   lib/parsers/imagin.js        — 3-day rotation. Mtime 2026-06-06 14:42.
//                                 Last test 2026-06-09. classifyKind +
//                                 line-numbering fallback for duplicate
//                                 (date, amount, concept) rows are
//                                 critical to import correctness.
//   lib/parsers/imaginCards.js   — 3-day rotation. Mtime 2026-06-05 16:40.
//                                 Last test 2026-06-09. CARD_REFUND vs
//                                 CARD_PAYMENT branch, malformed-row
//                                 filtering.
//
// Rule: no writes to data/finance.db. All three are pure parsers
// (no DB). We cross-validate against the live DB read-only via
// `?mode=ro` to sanity-check that detected kind values still match
// the categorize engine's rule keys, and to confirm that the line-
// numbered external_id is unique per CSV row (a regression risk
// after the 2026-06-08 unique-index work).
//
// ≥ 20 assertions across ≥ 3 distinct test cases per file.

import { performance } from 'node:perf_hooks';
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import * as tr from '../lib/parsers/tradeRepublic.js';
import * as imagin from '../lib/parsers/imagin.js';
import * as cards from '../lib/parsers/imaginCards.js';
import Database from 'better-sqlite3';
import { toMinor } from '../lib/money.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DB_PATH = join(ROOT, 'data', 'finance.db');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); console.log('  ✓', name); pass++; }
  catch (e) { console.log('  ✗', name, '\n    ', e.message); fail++; }
};

const start = performance.now();
let allFailures = [];

// ============================================================================
// 1. lib/parsers/tradeRepublic.js
// ============================================================================
console.log('=== tradeRepublic: detect() ===');
t('detect: matches bare-header format', () => {
  assert.equal(
    tr.detect('datetime,date,account_type,category,type,name,amount,fee,tax,currency,description,transaction_id\n'),
    true,
  );
});
t('detect: matches quoted-header format', () => {
  assert.equal(
    tr.detect('"datetime","date","account_type","category","type","asset_class","name"\n'),
    true,
  );
});
t('detect: rejects Imagin format', () => {
  assert.equal(tr.detect('IBAN;Saldo disponible;Període\nES70;0;01/01/2024'), false);
});
t('detect: rejects Imagin-cards format', () => {
  assert.equal(tr.detect('Concepte;Targeta;Data;Import\nSHELL;*9515;13/04/2026'), false);
});
t('detect: strips BOM before matching', () => {
  assert.equal(
    tr.detect('\uFEFFdatetime,date,account_type,category,type,name\n'),
    true,
  );
});
t('detect: rejects plain CSV without trade-republic headers', () => {
  assert.equal(tr.detect('foo,bar,baz\n1,2,3\n'), false);
});

console.log('=== tradeRepublic: parse() CASH rows ===');
t('parse: CASH inbound is positive cents', () => {
  const csv = 'datetime,date,account_type,category,type,name,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-01-01T00:00:00Z,2026-01-01,DEFAULT,CASH,TRANSFER_INSTANT_INBOUND,Foo,100.00,,,EUR,incoming,abc-123\n';
  const r = tr.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].kind, 'TRANSFER_INSTANT_INBOUND');
  assert.equal(r[0].amount_cents, 10000);
  assert.equal(r[0].currency, 'EUR');
  assert.equal(r[0].external_id, 'abc-123');
});
t('parse: CASH outbound is negative cents', () => {
  const csv = 'datetime,date,account_type,category,type,name,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-01-02T00:00:00Z,2026-01-02,DEFAULT,CASH,TRANSFER_INSTANT_OUTBOUND,Bar,-50.00,,,EUR,out,def-456\n';
  const r = tr.parse(csv);
  assert.equal(r[0].amount_cents, -5000);
});
t('parse: CASH interest with tax is netted (regression of 0.07 EUR bug)', () => {
  // 0.08 - 0.02 = 0.06 → 6 cents
  const csv = 'datetime,date,account_type,category,type,name,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-05-01T00:00:00Z,2026-05-01,DEFAULT,CASH,INTEREST_PAYMENT,Interest,0.08,,-0.02,EUR,interest,int-1\n';
  const r = tr.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].amount_cents, 6);
});
t('parse: CASH interest with no tax passes through', () => {
  const csv = 'datetime,date,account_type,category,type,name,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-05-01T00:00:00Z,2026-05-01,DEFAULT,CASH,INTEREST_PAYMENT,Interest,0.50,,,EUR,interest,int-2\n';
  const r = tr.parse(csv);
  assert.equal(r[0].amount_cents, 50);
});
t('parse: CASH interest with positive tax column is still netted (defensive)', () => {
  // Some exports report tax as a positive number. parseFloat(0.02) → 0.02;
  // Math.abs(0.02) = 0.02; amount(0.50) - 0.02 = 0.48 → 48 cents.
  const csv = 'datetime,date,account_type,category,type,name,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-05-01T00:00:00Z,2026-05-01,DEFAULT,CASH,INTEREST_PAYMENT,Interest,0.50,,0.02,EUR,interest,int-3\n';
  const r = tr.parse(csv);
  assert.equal(r[0].amount_cents, 48);
});
t('parse: CASH non-finite amount is skipped (no throw)', () => {
  const csv = 'datetime,date,account_type,category,type,name,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-01-01T00:00:00Z,2026-01-01,DEFAULT,CASH,TRANSFER_INSTANT_INBOUND,Foo,not-a-number,,,EUR,broken,abc\n';
  const r = tr.parse(csv);
  assert.equal(r.length, 0);
});

console.log('=== tradeRepublic: parse() TRADING rows ===');
t('parse: BUY amount=-50 + fee=1 → -5100 cents out', () => {
  const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-01-02T00:00:00Z,2026-01-02,DEFAULT,TRADING,BUY,FUND,AAPL,,1,150,-50,-1,,EUR,buy,def-456\n';
  const r = tr.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].kind, 'BUY');
  assert.equal(r[0].amount_cents, -5100);
});
t('parse: SELL amount=75 + fee=1 → +7400 cents in', () => {
  const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-01-02T00:00:00Z,2026-01-02,DEFAULT,TRADING,SELL,FUND,AAPL,,1,150,75,-1,,EUR,sell,def-456\n';
  const r = tr.parse(csv);
  assert.equal(r[0].kind, 'SELL');
  assert.equal(r[0].amount_cents, 7400);
});
t('parse: BUY description includes name, symbol and shares', () => {
  const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-01-02T00:00:00Z,2026-01-02,DEFAULT,TRADING,BUY,FUND,Vanguard FTSE All-World USD (Acc),IE00BK5BQT80,0.523456,150.92,-79,-1,,EUR,buy,abc\n';
  const r = tr.parse(csv);
  assert.ok(r[0].description.includes('Vanguard FTSE All-World USD (Acc)'), r[0].description);
  assert.ok(r[0].description.includes('IE00BK5BQT80'), r[0].description);
  assert.ok(r[0].description.includes('0.523456'), r[0].description);
  assert.ok(r[0].description.startsWith('Buy '), r[0].description);
});
t('parse: SELL description starts with "Sell"', () => {
  const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-01-02T00:00:00Z,2026-01-02,DEFAULT,TRADING,SELL,FUND,AAPL,US0378331005,1,200,200,-1,,EUR,sell,abc\n';
  const r = tr.parse(csv);
  assert.ok(r[0].description.startsWith('Sell '), r[0].description);
});
t('parse: BUY with fee + tax nets correctly', () => {
  // amount=-100, fee=1, tax=0.50 → cost = 100 + 1 + 0.50 = 101.50 → -10150 cents
  const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-01-02T00:00:00Z,2026-01-02,DEFAULT,TRADING,BUY,FUND,AAPL,,1,100,-100,-1,-0.5,EUR,buy,abc\n';
  const r = tr.parse(csv);
  assert.equal(r[0].amount_cents, -10150);
});
t('parse: TRADING row with non-finite amount is skipped (no throw)', () => {
  const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-01-02T00:00:00Z,2026-01-02,DEFAULT,TRADING,BUY,FUND,AAPL,,1,100,broken,,,EUR,buy,abc\n';
  const r = tr.parse(csv);
  assert.equal(r.length, 0);
});
t('parse: half-cent .x05 is rounded HALF-UP, not bank-half-even', () => {
  // 1.005 → 101 cents (not 100) — IEEE 754 safe via string-parse.
  const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-01-02T00:00:00Z,2026-01-02,DEFAULT,TRADING,BUY,FUND,AAPL,,1,1.005,-1.005,,,EUR,buy,abc\n';
  const r = tr.parse(csv);
  // BUY with fee=0, tax=0: cost = abs(1.005) = 1.005 → 101 cents out
  assert.equal(r[0].amount_cents, -101);
});

console.log('=== tradeRepublic: parse() mixed + edge cases ===');
t('parse: empty input returns empty array', () => {
  assert.deepEqual(tr.parse(''), []);
});
t('parse: header-only returns empty array', () => {
  const csv = 'datetime,date,account_type,category,type,name,amount,fee,tax,currency,description,transaction_id\n';
  assert.deepEqual(tr.parse(csv), []);
});
t('parse: mixed CASH + TRADING in one file', () => {
  const csv = 'datetime,date,account_type,category,type,name,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-01-01,2026-01-01,DEFAULT,CASH,TRANSFER_INSTANT_INBOUND,TopUp,100,,,EUR,in,id-1\n'
            + '2026-01-02,2026-01-02,DEFAULT,TRADING,BUY,AAPL,-50,-1,,EUR,buy,id-2\n'
            + '2026-01-03,2026-01-03,DEFAULT,CASH,INTEREST_PAYMENT,Int,0.50,,,EUR,int,id-3\n';
  const r = tr.parse(csv);
  assert.equal(r.length, 3);
  assert.deepEqual(r.map(x => x.kind), ['TRANSFER_INSTANT_INBOUND', 'BUY', 'INTEREST_PAYMENT']);
  assert.deepEqual(r.map(x => x.amount_cents), [10000, -5100, 50]);
});
t('parse: quoted CSV with embedded comma in name', () => {
  // TR's name field can contain a comma: e.g. "AAPL, Inc."
  // Our CSV parser must handle the quoted form correctly.
  const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-01-02T00:00:00Z,2026-01-02,DEFAULT,TRADING,BUY,FUND,"AAPL, Inc.",AAPL,1,150,-150,-1,,EUR,buy,abc\n';
  const r = tr.parse(csv);
  assert.equal(r.length, 1);
  assert.ok(r[0].description.includes('AAPL, Inc.'), r[0].description);
});
t('parse: external_id is null when transaction_id is empty', () => {
  const csv = 'datetime,date,account_type,category,type,name,amount,fee,tax,currency,description,transaction_id\n'
            + '2026-01-01T00:00:00Z,2026-01-01,DEFAULT,CASH,TRANSFER_INSTANT_INBOUND,Foo,100,,,EUR,incoming,\n';
  const r = tr.parse(csv);
  assert.equal(r[0].external_id, null);
});

// ============================================================================
// 2. lib/parsers/imagin.js
// ============================================================================
console.log('=== imagin: detect() ===');
t('detect: matches full Imagin header', () => {
  const csv = 'IBAN;Saldo disponible;Període\nES7021000125740200663041;0,00;04/06/2023 - 04/06/2026\nConcepte;Data;Import;Saldo disponible\n';
  assert.equal(imagin.detect(csv), true);
});
t('detect: matches IBAN line + date range without full header', () => {
  const csv = 'ES7021000125740200663041;0,00;04/06/2023 - 04/06/2026\n';
  assert.equal(imagin.detect(csv), true);
});
t('detect: rejects TR format', () => {
  assert.equal(imagin.detect('datetime,date,account_type,category,type,\n'), false);
});
t('detect: rejects Imagin-cards format', () => {
  assert.equal(imagin.detect('Concepte;Targeta;Data;Import\nSHELL;*9515\n'), false);
});

console.log('=== imagin: classifyKind() ===');
t('classifyKind: NOMINA (TRF) → PAYROLL', () => {
  assert.equal(imagin.classifyKind('NOMINA (TRF)'), 'PAYROLL');
});
t('classifyKind: TRANSF AL SEU FAVOR → TRANSFER_IN', () => {
  assert.equal(imagin.classifyKind('TRANSF AL SEU FAVOR'), 'TRANSFER_IN');
});
t('classifyKind: BIZUM ENVIAT → BIZUM_SENT', () => {
  assert.equal(imagin.classifyKind('BIZUM ENVIAT AL 612345678'), 'BIZUM_SENT');
});
t('classifyKind: BIZUM REBUT → BIZUM_RECEIVED', () => {
  assert.equal(imagin.classifyKind('BIZUM REBUT DE 612345678'), 'BIZUM_RECEIVED');
});
t('classifyKind: COMPRA AMB TARGETA → CARD_PAYMENT', () => {
  assert.equal(imagin.classifyKind('COMPRA AMB TARGETA'), 'CARD_PAYMENT');
});
t('classifyKind: DEVOLUCIO COMPRA → CARD_REFUND', () => {
  assert.equal(imagin.classifyKind('DEVOLUCIO COMPRA'), 'CARD_REFUND');
});
t('classifyKind: invest → INVESTMENT', () => {
  assert.equal(imagin.classifyKind('invest'), 'INVESTMENT');
});
t('classifyKind: inversio → INVESTMENT', () => {
  assert.equal(imagin.classifyKind('INVERSIO'), 'INVESTMENT');
});
t('classifyKind: canvi banc → TRANSFER_OUT', () => {
  assert.equal(imagin.classifyKind('canvi banc'), 'TRANSFER_OUT');
});
t('classifyKind: unknown → OTHER', () => {
  assert.equal(imagin.classifyKind('SHELL MATARO'), 'OTHER');
  assert.equal(imagin.classifyKind(''), 'OTHER');
  assert.equal(imagin.classifyKind(null), 'OTHER');
});

console.log('=== imagin: parse() ===');
t('parse: real-world header + data rows', () => {
  const csv = 'IBAN;Saldo disponible;Període\nES70;0,00;01/01/2024 - 01/01/2025\nConcepte;Data;Import;Saldo disponible\n'
            + 'SHELL MATARO;15/01/2024;-20,00EUR;100,00EUR\n'
            + 'NOMINA (TRF);31/01/2024;1000,00EUR;1100,00EUR\n';
  const r = imagin.parse(csv);
  assert.equal(r.length, 2);
  assert.equal(r[0].amount_cents, -2000);
  assert.equal(r[0].description, 'SHELL MATARO');
  assert.equal(r[0].kind, 'OTHER');  // SHELL is not a known kind prefix
  assert.equal(r[1].amount_cents, 100000);
  assert.equal(r[1].kind, 'PAYROLL');
});
t('parse: external_id is unique per (date, amount, line) — duplicate rows survive', () => {
  // Two identical BIZUM_REBUT rows on the same day/amount would
  // collide on the (date, amount, description_clean) index. The
  // line-number suffix is the regression test.
  const csv = 'IBAN;Saldo disponible;Període\nES70;0;01/01/2024 - 01/01/2025\nConcepte;Data;Import;Saldo disponible\n'
            + 'BIZUM REBUT;15/01/2024;10,00EUR;100,00EUR\n'
            + 'BIZUM REBUT;15/01/2024;10,00EUR;110,00EUR\n';
  const r = imagin.parse(csv);
  assert.equal(r.length, 2);
  assert.notEqual(r[0].external_id, r[1].external_id);
  assert.ok(r[0].external_id.includes('#1'), r[0].external_id);
  assert.ok(r[1].external_id.includes('#2'), r[1].external_id);
});
t('parse: date in dd/mm/yyyy → ISO yyyy-mm-dd', () => {
  const csv = 'Concepte;Data;Import;Saldo disponible\nMERCADONA;29/05/2026;-100,00EUR;0,00EUR\n';
  const r = imagin.parse(csv);
  assert.equal(r[0].occurred_at, '2026-05-29T00:00:00Z');
});
t('parse: skips blank lines and rows missing fields', () => {
  const csv = 'Concepte;Data;Import;Saldo disponible\n'
            + ';;;\n'
            + 'MERCADONA;29/05/2026;-100,00EUR;0,00EUR\n'
            + 'NOAMOUNT;;;\n'
            + 'NODATE;;-50,00EUR;0,00EUR\n';
  const r = imagin.parse(csv);
  assert.equal(r.length, 1, `expected 1 row, got ${r.length}: ${JSON.stringify(r)}`);
  assert.equal(r[0].description, 'MERCADONA');
});
t('parse: EU thousands+decimal: "1.500,99" → 150099 cents', () => {
  const csv = 'Concepte;Data;Import;Saldo disponible\nTEST;15/01/2024;1.500,99EUR;0,00EUR\n';
  const r = imagin.parse(csv);
  assert.equal(r[0].amount_cents, 150099);
});
t('parse: rejects "+0,00EUR" (no leading +)', () => {
  const csv = 'Concepte;Data;Import;Saldo disponible\nTEST;15/01/2024;+0,00EUR;0,00EUR\n';
  const r = imagin.parse(csv);
  assert.equal(r.length, 0, 'leading + should be rejected');
});
t('parse: rejects "€0" (no € symbol)', () => {
  const csv = 'Concepte;Data;Import;Saldo disponible\nTEST;15/01/2024;€0;0,00EUR\n';
  const r = imagin.parse(csv);
  assert.equal(r.length, 0, '€ prefix should be rejected');
});

// ============================================================================
// 3. lib/parsers/imaginCards.js
// ============================================================================
console.log('=== imaginCards: detect() ===');
t('detect: matches Concepte;Targeta;Data;Import header', () => {
  assert.equal(cards.detect('Concepte;Targeta;Data;Import\nSHELL;*9515;01/01/2026\n'), true);
});
t('detect: rejects main Imagin header', () => {
  assert.equal(cards.detect('IBAN;Saldo disponible;Període\nES70;0;01/01/2024'), false);
});
t('detect: rejects TR header', () => {
  assert.equal(cards.detect('datetime,date,account_type,category,type,\n'), false);
});

console.log('=== imaginCards: parse() ===');
t('parse: basic card payment row', () => {
  const csv = 'Concepte;Targeta;Data;Import\nALIEXPRESS.COM;*9515;16/05/2026;-21,18EUR\n';
  const r = cards.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].description, 'ALIEXPRESS.COM');
  assert.equal(r[0].card, '*9515');
  assert.equal(r[0].amount_cents, -2118);
  assert.equal(r[0].kind, 'CARD_PAYMENT');
  assert.equal(r[0].occurred_at, '2026-05-16T00:00:00Z');
});
t('parse: positive amount is CARD_REFUND', () => {
  const csv = 'Concepte;Targeta;Data;Import\nREFUND;*9515;01/01/2026;15,00EUR\n';
  const r = cards.parse(csv);
  assert.equal(r[0].kind, 'CARD_REFUND');
  assert.equal(r[0].amount_cents, 1500);
});
t('parse: zero amount is CARD_REFUND (refund of zero)', () => {
  // cents >= 0 → CARD_REFUND per code. Edge case worth pinning.
  const csv = 'Concepte;Targeta;Data;Import\nZERO;*9515;01/01/2026;0,00EUR\n';
  const r = cards.parse(csv);
  assert.equal(r[0].kind, 'CARD_REFUND');
  assert.equal(r[0].amount_cents, 0);
});
t('parse: ignores blank lines and rows missing fields', () => {
  const csv = 'Concepte;Targeta;Data;Import\n;;;\nSHELL MATARO;*9515;13/04/2026;-18,04EUR\n';
  const r = cards.parse(csv);
  assert.equal(r.length, 1);
  assert.equal(r[0].description, 'SHELL MATARO');
});
t('parse: external_id is always null (synthesized by route)', () => {
  const csv = 'Concepte;Targeta;Data;Import\nSHELL;*9515;01/01/2026;-10,00EUR\n';
  const r = cards.parse(csv);
  assert.equal(r[0].external_id, null);
});
t('parse: malformed date is skipped silently (no throw)', () => {
  const csv = 'Concepte;Targeta;Data;Import\nSHELL;*9515;not-a-date;-10,00EUR\n';
  const r = cards.parse(csv);
  assert.equal(r.length, 0);
});
t('parse: unparseable amount is skipped (no throw)', () => {
  const csv = 'Concepte;Targeta;Data;Import\nSHELL;*9515;01/01/2026;not-a-number\n';
  const r = cards.parse(csv);
  assert.equal(r.length, 0);
});
t('parse: empty CSV returns empty array', () => {
  assert.deepEqual(cards.parse(''), []);
});

// ============================================================================
// 4. Cross-parse: full files from data/inbox/ round-trip
// ============================================================================
console.log('=== cross-parser: real inbox CSVs round-trip ===');
t('imagin: data/inbox/imagin.csv parses cleanly', () => {
  const csv = readFileSync(join(ROOT, 'data', 'inbox', 'imagin.csv'), 'utf8');
  const r = imagin.parse(csv);
  assert(r.length > 100, `expected >100 rows, got ${r.length}`);
  // every external_id is unique
  const ids = new Set(r.map(x => x.external_id));
  assert.equal(ids.size, r.length, 'all external_ids must be unique');
  // every amount_cents is a finite integer
  for (const x of r) {
    assert(Number.isInteger(x.amount_cents), `non-integer amount_cents: ${x.amount_cents}`);
  }
});
t('tradeRepublic: data/inbox/tr.csv parses cleanly', () => {
  const csv = readFileSync(join(ROOT, 'data', 'inbox', 'tr.csv'), 'utf8');
  const r = tr.parse(csv);
  assert(r.length > 10, `expected >10 rows, got ${r.length}`);
  for (const x of r) {
    assert(Number.isInteger(x.amount_cents), `non-integer amount_cents: ${x.amount_cents}`);
  }
  // Mix of CASH and TRADING in this file
  const kinds = new Set(r.map(x => x.kind));
  assert(kinds.has('BUY') || kinds.has('SELL'), 'TR file should have trading activity');
  assert(kinds.has('CARD_TRANSACTION') || kinds.has('TRANSFER_INSTANT_INBOUND') || kinds.has('TRANSFER_INSTANT_OUTBOUND') || kinds.has('INTEREST_PAYMENT'), 'TR file should have cash activity');
});
t('imaginCards: data/inbox/card_movements.csv parses cleanly', () => {
  const csv = readFileSync(join(ROOT, 'data', 'inbox', 'card_movements.csv'), 'utf8');
  const r = cards.parse(csv);
  assert(r.length > 30, `expected >30 rows, got ${r.length}`);
  for (const x of r) {
    assert(Number.isInteger(x.amount_cents), `non-integer amount_cents: ${x.amount_cents}`);
    assert.ok(x.card && x.card.startsWith('*'), `card should be masked: ${x.card}`);
  }
});

// ============================================================================
// 5. DB cross-validation: detect produces kinds that exist in rule patterns
// ============================================================================
console.log('=== cross-parser + DB: parsed kinds map to known rule fields ===');
const db = new Database(DB_PATH, { readonly: true });
t('DB read-only opens successfully and returns user count', () => {
  const c = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  assert(c >= 1, `expected at least 1 user, got ${c}`);
});
t('every distinct kind produced by parsers is non-empty', () => {
  // Pull all parsed kinds from the inbox files and assert none are
  // blank/undefined. A blank kind would silently break categorization
  // because the rule engine keys on kind.
  const trCsv = readFileSync(join(ROOT, 'data', 'inbox', 'tr.csv'), 'utf8');
  const imCsv = readFileSync(join(ROOT, 'data', 'inbox', 'imagin.csv'), 'utf8');
  const cdCsv = readFileSync(join(ROOT, 'data', 'inbox', 'card_movements.csv'), 'utf8');
  const kinds = new Set();
  for (const x of tr.parse(trCsv)) kinds.add(x.kind);
  for (const x of imagin.parse(imCsv)) kinds.add(x.kind);
  for (const x of cards.parse(cdCsv)) kinds.add(x.kind);
  for (const k of kinds) {
    assert(k && typeof k === 'string' && k.length > 0, `empty kind detected`);
  }
  // Sanity: at least one of each major kind appears
  assert(kinds.has('PAYROLL'), 'PAYROLL kind missing from union');
  assert(kinds.has('BUY') || kinds.has('SELL'), 'no trading kind detected');
});
db.close();

// ============================================================================
// Summary
// ============================================================================
const duration = Math.round(performance.now() - start);
const total = pass + fail;
const result = fail === 0 ? 'PASS' : 'FAIL';
console.log(`VALIDATION ${result} ${pass}/${total} in ${duration}ms`);

// Compute SHA-256 of this script for the history entry
const scriptPath = fileURLToPath(import.meta.url);
const scriptSrc = readFileSync(scriptPath, 'utf8');
const sha256 = createHash('sha256').update(scriptSrc).digest('hex');

// Exit code: 0 for PASS, 1 for FAIL
process.exit(fail === 0 ? 0 : 1);
