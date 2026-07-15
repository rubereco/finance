// scripts/import-cards.js
// Import the Imagin card-only movements CSV, which contains the real merchant
// names for card transactions (the main Imagin CSV sometimes replaces them
// with the generic "COMPRA AMB TARGETA" label, but not always — sometimes
// it already has the real name as kind=OTHER).
//
// Reconciliation rules:
//   - For each card row, look for any existing Imagin transaction with the
//     same date and amount (regardless of kind or description).
//   - If exactly one match:
//       - If the existing description is "COMPRA AMB TARGETA" and the card
//         row has a real merchant name → UPDATE the existing row's
//         description to the real merchant name and re-categorize.
//       - Otherwise (existing has a real name already) → SKIP, no change.
//   - If multiple matches → log a warning, skip.
//   - If no match → the card movement is NOT in the main statement. This
//     usually means the bank hasn't settled it yet, or there's an amount
//     mismatch (e.g. card pre-auth vs settled amount). We DO NOT insert
//     these as new transactions — that would double-count. They're logged
//     so the user can review.
//
// Idempotent: re-running after a clean import will find the now-updated
// real-name rows and skip them.
//
// Usage: node scripts/import-cards.js [path-to-csv]

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { parse as parseCards } from '../lib/parsers/imaginCards.js';
import { applyRulesToTransaction } from '../lib/categorize.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DB_PATH = process.env.DB_PATH || join(ROOT, 'data', 'finance.db');

const filePath = process.argv[2] || join(ROOT, 'data', 'inbox', 'card_movements.csv');
const text = readFileSync(filePath, 'utf8');
const parsed = parseCards(text);

if (parsed.length === 0) {
  console.log('No card rows parsed.');
  process.exit(0);
}
console.log(`Parsed ${parsed.length} card movements from ${filePath}`);

const db = new Database(DB_PATH);
db.pragma('foreign_keys = ON');

const src = db.prepare('SELECT id FROM sources WHERE name = ?').get('Imagin');
if (!src) { console.error('Imagin source not in DB. Run seed first.'); process.exit(1); }
const sourceId = src.id;

const findExisting = db.prepare(`
  SELECT id, description_raw, description_clean, kind, category_id
  FROM transactions
  WHERE source_id = ? AND date(occurred_at) = ? AND amount_cents = ?
  ORDER BY id
`);

const updateStmt = db.prepare(`
  UPDATE transactions
  SET description_raw = ?, description_clean = ?,
      kind = ?, category_id = ?, subcategory = ?, merchant_id = ?,
      updated_at = datetime('now')
  WHERE id = ?
`);

const insertStmt = db.prepare(`
  INSERT OR IGNORE INTO transactions
    (source_id, external_id, occurred_at, amount_cents, currency, flow, kind,
     description_raw, description_clean, category_id, subcategory, merchant_id, account)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

let updated = 0, skipped = 0, inserted = 0, ambiguous = 0;
let unmatchedLogged = 0;

const reconcile = db.transaction(() => {
  for (const t of parsed) {
    const descClean = (t.description || '').toUpperCase().trim();
    const day = t.occurred_at.slice(0, 10);
    const matches = findExisting.all(sourceId, day, t.amount_cents);

    if (matches.length > 1) {
      ambiguous++;
      // Don't print for the common case of "this card was already imported twice with different names"
      if (ambiguous <= 5) {
        console.warn(`  ⚠ ambiguous: ${t.description} ${day} ${(t.amount_cents/100).toFixed(2)} — ${matches.length} matches, skipping`);
      }
      continue;
    }

    if (matches.length === 1) {
      const m = matches[0];
      // If the existing row already has a real merchant name (i.e. it's not
      // the generic "COMPRA AMB TARGETA"), nothing to do.
      if (m.description_clean !== 'COMPRA AMB TARGETA') {
        skipped++;
        continue;
      }
      // Otherwise, upgrade the description to the real merchant name.
      const cat = applyRulesToTransaction(db, {
        description: t.description,
        description_clean: descClean,
        kind: t.kind,
      });
      updateStmt.run(
        t.description, descClean,
        t.kind, cat.category_id, cat.subcategory, cat.merchant_id,
        m.id
      );
      updated++;
    } else {
      // No matching (date, amount) row in the main Imagin statement.
      // The card movement is either unsettled, an amount mismatch with
      // the main statement, or a duplicate with slightly different timing.
      // We do NOT insert it as a new transaction — that would inflate
      // Imagin's outflows and break the per-account balance. Log it for
      // manual review.
      if (unmatchedLogged < 10) {
        console.warn(`  ⓘ unmatched card: ${t.description} ${day} ${(t.amount_cents/100).toFixed(2)} EUR (not in main statement — not imported)`);
      }
      unmatchedLogged++;
    }
  }
});

reconcile();

// Auto-learn merchants for the new transactions
if (inserted > 0) {
  const learned = db.prepare(`
    INSERT OR IGNORE INTO merchants (name, category_id, subcategory)
    SELECT DISTINCT t.description_clean, t.category_id, t.subcategory
    FROM transactions t
    WHERE t.source_id = ? AND t.category_id IS NOT NULL
      AND t.description_clean != ''
      AND t.description_clean NOT IN (SELECT name FROM merchants)
  `).run(sourceId);
  console.log(`  Merchants learned: ${learned.changes}`);
}

console.log(`\n  Updated (replaced "COMPRA AMB TARGETA"): ${updated}`);
console.log(`  Skipped (already had real name):         ${skipped}`);
console.log(`  Inserted (new card transactions):        ${inserted}`);
if (ambiguous) console.log(`  Ambiguous matches (skipped):             ${ambiguous}`);
if (unmatchedLogged) console.log(`  Unmatched in main statement (not imported): ${unmatchedLogged}  (review manually)`);
console.log('  ✓ done');

db.close();
