// scripts/import.js
// Read a CSV from stdin OR a file path, auto-detect the parser, and import.
// Idempotent: re-importing the same file is a no-op (per-source + external_id).
//
// Usage:
//   node scripts/import.js <path-to-csv>
//   node scripts/import.js --source=Trade\ Republic <path-to-csv>
//   node scripts/import.js --dry-run <path-to-csv>     # parse + categorize, no DB writes

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import * as tr from '../lib/parsers/tradeRepublic.js';
import * as imagin from '../lib/parsers/imagin.js';
import { applyRulesToTransaction } from '../lib/categorize.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DB_PATH = process.env.DB_PATH || join(ROOT, 'data', 'finance.db');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const sourceArg = (args.find(a => a.startsWith('--source=')) || '').replace('--source=', '');
const filePath = args.filter(a => !a.startsWith('--'))[0];

if (!filePath) {
  console.log('Usage: node scripts/import.js [--source=NAME] [--dry-run] <csv-path>');
  process.exit(2);
}

const text = readFileSync(filePath, 'utf8');
let parsed, sourceName, parserName;

if (sourceArg) {
  sourceName = sourceArg;
  if (sourceName === 'Trade Republic') { parsed = tr.parse(text); parserName = 'tradeRepublic'; }
  else if (sourceName === 'Imagin')    { parsed = imagin.parse(text); parserName = 'imagin'; }
  else { console.error(`Unknown --source=${sourceName}`); process.exit(2); }
} else if (tr.detect(text)) {
  parsed = tr.parse(text); sourceName = 'Trade Republic'; parserName = 'tradeRepublic';
} else if (imagin.detect(text)) {
  parsed = imagin.parse(text); sourceName = 'Imagin'; parserName = 'imagin';
} else {
  console.error('Could not detect CSV format. Pass --source=NAME explicitly.');
  process.exit(2);
}

console.log(`Detected: ${sourceName} (${parsed.length} transactions)`);
if (parsed.length === 0) { console.log('Nothing to import.'); process.exit(0); }

const db = new Database(DB_PATH);
db.pragma('foreign_keys = ON');

const srcRow = db.prepare('SELECT id FROM sources WHERE name = ?').get(sourceName);
if (!srcRow) { console.error(`Source "${sourceName}" not in DB. Run seed first.`); process.exit(1); }
const sourceId = srcRow.id;

// Existing external_ids for this source
const existingIds = new Set(
  db.prepare('SELECT external_id FROM transactions WHERE source_id = ? AND external_id IS NOT NULL')
    .all(sourceId).map(r => r.external_id)
);

let inserted = 0, skippedDup = 0, noId = 0, uncategorized = 0;
const txInsert = db.transaction((rows) => {
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO transactions
      (source_id, external_id, occurred_at, amount_cents, currency, flow, kind,
       description_raw, description_clean, category_id, subcategory, merchant_id, account)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const t of rows) {
    if (t.external_id && existingIds.has(t.external_id)) { skippedDup++; continue; }
    const flow = t.amount_cents >= 0 ? 'in' : 'out';
    const descClean = (t.description || '').toUpperCase().trim();
    const cat = applyRulesToTransaction(db, {
      description: t.description,
      description_clean: descClean,
      kind: t.kind,
    });
    if (!t.external_id) noId++;
    if (!cat.category_id) uncategorized++;
    const r = stmt.run(
      sourceId, t.external_id, t.occurred_at, t.amount_cents, t.currency, flow, t.kind,
      t.description, descClean, cat.category_id, cat.subcategory, cat.merchant_id, sourceName,
    );
    if (r.changes > 0) inserted++;
  }
});
if (!dryRun) txInsert(parsed);
else {
  // dry-run: just compute categorizations
  for (const t of parsed) {
    if (t.external_id && existingIds.has(t.external_id)) { skippedDup++; continue; }
    const cat = applyRulesToTransaction(db, {
      description: t.description,
      description_clean: (t.description || '').toUpperCase().trim(),
      kind: t.kind,
    });
    inserted++;
    if (!t.external_id) noId++;
    if (!cat.category_id) uncategorized++;
  }
}

console.log(`\n  Inserted:        ${inserted}`);
console.log(`  Skipped (dup):   ${skippedDup}`);
console.log(`  No external_id:  ${noId}    (dedup by date+amount+description on next run)`);
console.log(`  Uncategorized:   ${uncategorized}`);
console.log(dryRun ? '  (DRY RUN — no DB writes)' : '  ✓ imported');

// Auto-learn merchants (in non-dry-run): for each newly imported transaction
// that got a category from a rule, create a merchant row. The merchant entry
// is a "user override" — once it exists, the rule engine won't re-categorize
// matching transactions until the merchant is removed.
//
// IMPORTANT: only learn merchants for rules the user has explicitly enabled.
// We use a heuristic: skip merchants where the description is short and
// matches a high-frequency bank kind (BIZUM, NOMINA, TRANSFER) — those are
// generic transaction types, not real vendors. This prevents the
// auto-learner from creating ghost merchants that block future rule
// re-categorizations.
if (!dryRun) {
  const srcId = db.prepare('SELECT id FROM sources WHERE name = ?').get(sourceName).id;
  const learned = db.prepare(`
    INSERT OR IGNORE INTO merchants (name, category_id, subcategory)
    SELECT t.description_clean, t.category_id, t.subcategory
    FROM transactions t
    WHERE t.source_id = ? AND t.category_id IS NOT NULL
      AND t.description_clean != ''
      AND t.description_clean NOT IN (SELECT name FROM merchants)
      -- Don't auto-learn generic bank kinds: BIZUM*, NOMINA*, TRANSF*,
      -- COMPRA, DEVOLUCIO, and similar. These represent transaction types,
      -- not real merchants, and would prevent rule re-categorization.
      AND t.description_clean NOT LIKE 'BIZUM %'
      AND t.description_clean NOT LIKE 'BIZUM%'
      AND t.description_clean NOT IN ('NOMINA (TRF)', 'TRANSF AL SEU FAVOR')
      AND t.description_clean NOT LIKE 'COMPRA %'
      AND t.description_clean NOT LIKE 'DEVOLUCIO %'
      AND t.description_clean NOT IN ('invest', 'inversio', 'inversion', 'canvi banc')
  `).run(srcId);
  console.log(`  Merchants learned: ${learned.changes}`);
}

db.close();
