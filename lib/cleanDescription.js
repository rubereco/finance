// lib/cleanDescription.js
// Deterministic cleaner for bank transaction descriptions. Translates
// the rules from the finance cleaning spec (originally an LLM system
// prompt) into a set of regex passes so we can run it on every import
// and on historical rows without a network call.

import { applyRulesToTransaction } from './categorize.js';
//
// Inputs:
//   raw        : the bank-supplied description, in whatever case
//   sourceName : the source/bank the row came from (e.g. "Trade Republic",
//                "Imagin"). Used for the special "INTEREST FROM <bank>"
//                rewrite so all interest payments from one bank group
//                together as a single merchant.
//
// Output: a clean canonical merchant / entity name.
//
// Rules (in order, matching the spec):
//   1. Strip leading action prefixes ("BUY", "INCOMING TRANSFER FROM",
//      "INTEREST PAYMENT FOR", "SELL", etc.).
//   2. Remove financial identifiers: ISINs (12-char, 2-letter+9+1),
//      IBANs (2-letter+2-digit+8-30 alphanumeric), and UUIDs
//      (8-4-4-4-12 hex), with or without surrounding parens.
//   3. Remove phone handles in parens (e.g. "(+34-688948532)") — these
//      are personal identifiers, not part of the merchant name.
//   4. Remove trailing share multipliers ("x 0.267961", "× 1.550327").
//   5. Drop leftover empty parentheses and collapse whitespace.
//   6. Uppercase (the whole app matches on UPPERCASE description_clean).
//
// Special case: rows that look like "INTEREST PAYMENT FOR …" are
// rewritten to a constant "INTEREST FROM <sourceName>" so all interest
// payments from the same bank consolidate into one merchant row.

// Multi-word action prefixes first (so we don't strip "BUY" from
// "INCOMING TRANSFER FROM …" before the longer phrase matches).
const PREFIXES = [
  'INCOMING TRANSFER FROM',
  'OUTGOING TRANSFER FOR',
  'OUTGOING TRANSFER TO',
  'INTEREST PAYMENT FOR',
  'DIVIDEND PAYMENT FROM',
  'DIVIDEND FROM',
  'CARD PAYMENT TO',
  'PAYMENT TO',
  'TRANSFER TO',
  'BUY',
  'SELL',
];

// ISIN: 2 letters + 9 alphanumerics + 1 digit. Total 12 chars.
// Anchored by parens or word boundaries in the replacement passes.
const ISIN = /[A-Z]{2}[A-Z0-9]{9}\d/;

// IBAN: 2 letters + 2 digits + 8-30 alphanumerics. Greedy on the BBAN
// so we strip the whole code even when followed by other text.
const IBAN = /[A-Z]{2}\d{2}[A-Z0-9]{8,30}/;

// UUID (any version): 8-4-4-4-12 hex.
const UUID = /[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}/i;

// Trailing multiplier: " x 0.267961", " × 1.5", anchored to end of string.
const MULTIPLIER_TRAILING = /\s*[×x]\s*\d+(?:[.,]\d+)?\s*$/i;

// Phone-in-parens: e.g. "(+34-688948532)" or "(+1 555 123 4567)".
const PHONE = /\(\+\d{1,3}[- ]?\d[\d\s-]{3,}\)/g;

// Empty-paren cleanup: matches "()" or "(   )".
const EMPTY_PARENS = /\(\s*\)/g;

// Anywhere in the string, identifier runs in their own parens:
// e.g. "(IE00BK5BQT80)" or "(US8740541094)".
const PAREN_ISIN  = new RegExp('\\(\\s*' + ISIN.source  + '\\s*\\)', 'gi');
const PAREN_IBAN  = new RegExp('\\(\\s*' + IBAN.source  + '\\s*\\)', 'gi');
const PAREN_UUID  = new RegExp('\\(\\s*' + UUID.source  + '\\s*\\)', 'gi');

// Same, but the identifier stands on its own (no parens). Word
// boundaries keep the regex from eating part of a fund name.
const BARE_ISIN = new RegExp('\\b' + ISIN.source + '\\b', 'gi');
const BARE_IBAN = new RegExp('\\b' + IBAN.source + '\\b', 'gi');
const BARE_UUID = new RegExp('\\b' + UUID.source + '\\b', 'i'); // UUID is fixed-shape, single match

function stripLeadingPrefix(s) {
  const upper = s.toUpperCase();
  for (const p of PREFIXES) {
    if (upper.startsWith(p + ' ') || upper.startsWith(p + ',') || upper === p) {
      return s.slice(p.length).replace(/^[\s,]+/, '');
    }
  }
  return s;
}

function stripSeparators(s) {
  // Order matters: paren-wrapped first (so we remove "(ISIN)" and its
  // surrounding noise), then bare tokens. PHONE goes after because it
  // shares the paren shape.
  s = s.replace(PAREN_ISIN, '');
  s = s.replace(PAREN_IBAN, '');
  s = s.replace(PAREN_UUID, '');
  s = s.replace(PHONE, '');
  s = s.replace(BARE_ISIN, '');
  s = s.replace(BARE_IBAN, '');
  s = s.replace(BARE_UUID, '');
  return s;
}

export function cleanDescription(raw, { sourceName } = {}) {
  if (raw == null) return '';
  let s = String(raw).trim();
  if (!s) return '';

  // Special case: interest payments collapse to a single canonical
  // merchant per source. Done before the prefix strip so the spec's
  // "INTEREST PAYMENT FOR" rule wins over the generic prefix.
  if (/^INTEREST\s+PAYMENT\s+FOR\b/i.test(s)) {
    const bank = (sourceName || 'BANK').toUpperCase();
    return `INTEREST FROM ${bank}`;
  }

  s = stripLeadingPrefix(s);
  s = stripSeparators(s);
  s = s.replace(MULTIPLIER_TRAILING, '');
  s = s.replace(EMPTY_PARENS, '');
  s = s.replace(/\s+/g, ' ').trim();

  return s.toUpperCase();
}

// -----------------------------------------------------------------------------
// Bulk migration: re-clean every transaction for one user and reconcile the
// merchants table so the categorization layer still resolves to the right
// (and now de-duplicated) merchant row.
//
// Returns: { updated, renamed, merged, recategorized, dryRun } describing
// the changes applied (or that *would* be applied under dryRun).
//
// Idempotent: running it twice in a row leaves the DB in the same state
// (the second pass has no diff to apply).
// -----------------------------------------------------------------------------
export function recleanForUser(db, userId, { dryRun = false, sourceNameForRow } = {}) {
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new Error('recleanForUser: userId is required');
  }
  const txRows = db.prepare(`
    SELECT t.id, t.description_raw, t.description_clean, t.merchant_id,
           t.source_id, t.category_id, s.name AS source_name
    FROM transactions t
    JOIN sources s ON s.id = t.source_id
    WHERE t.user_id = ?
  `).all(userId);

  // Preload merchants keyed by name so the loop doesn't repeat lookups.
  const merchantByName = new Map(
    db.prepare(`SELECT id, name, category_id, subcategory FROM merchants WHERE user_id = ?`)
      .all(userId).map(m => [m.name, m])
  );
  const findMerchant = (name) => merchantByName.get(name) || null;

  const stats = { updated: 0, renamed: 0, merged: 0, recategorized: 0, dryRun: !!dryRun, changes: [] };
  const changes = []; // [{ txId, old, new, action }] — for surfacing in the UI / dry-run preview.

  const run = db.transaction(() => {
    for (const t of txRows) {
      const old = t.description_clean;
      const next = cleanDescription(t.description_raw, { sourceName: sourceNameForRow || t.source_name });
      if (!next || next === old) continue;

      // 1. Update the transaction's description_clean.
      if (!dryRun) {
        db.prepare(`UPDATE transactions SET description_clean = ? WHERE id = ? AND user_id = ?`)
          .run(next, t.id, userId);
      }
      stats.updated++;
      changes.push({ txId: t.id, old, new: next, action: 'clean' });

      // 2. Reconcile the merchants table.
      //    The transaction may be linked to an "old" merchant (by id or
      //    by name). The new clean string may or may not have a row.
      const oldMerchant = findMerchant(old);
      const newMerchant = findMerchant(next);
      let nextMerchantId = t.merchant_id;

      if (oldMerchant && !newMerchant) {
        // Rename: keep the user's category/subcategory, just retitle.
        if (!dryRun) {
          db.prepare(`UPDATE merchants SET name = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`)
            .run(next, oldMerchant.id, userId);
        }
        merchantByName.delete(old);
        merchantByName.set(next, { ...oldMerchant, name: next });
        nextMerchantId = oldMerchant.id;
        stats.renamed++;
        changes.push({ merchantId: oldMerchant.id, oldName: old, newName: next, action: 'rename' });
      } else if (oldMerchant && newMerchant && oldMerchant.id !== newMerchant.id) {
        // Merge: transactions that pointed at `oldMerchant` should now
        // point at `newMerchant`. If the old row has a category the new
        // doesn't, lift it over.
        if (!dryRun) {
          if (!newMerchant.category_id && oldMerchant.category_id) {
            db.prepare(`UPDATE merchants SET category_id = ?, subcategory = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`)
              .run(oldMerchant.category_id, oldMerchant.subcategory, newMerchant.id, userId);
            newMerchant.category_id = oldMerchant.category_id;
            newMerchant.subcategory = oldMerchant.subcategory;
          }
          db.prepare(`UPDATE transactions SET merchant_id = ? WHERE merchant_id = ? AND user_id = ?`)
            .run(newMerchant.id, oldMerchant.id, userId);
          // If nothing references the old merchant any more and it has
          // no category, drop it. (With a category we keep it as a
          // tombstone so we never lose user-set categorizations.)
          const stillUsed = db.prepare(`SELECT 1 FROM transactions WHERE merchant_id = ? AND user_id = ? LIMIT 1`)
            .get(oldMerchant.id, userId);
          if (!stillUsed && !oldMerchant.category_id) {
            db.prepare(`DELETE FROM merchants WHERE id = ? AND user_id = ?`).run(oldMerchant.id, userId);
            merchantByName.delete(old);
          } else if (!stillUsed) {
            // Keep but orphan. Not our problem; the user can decide.
            merchantByName.delete(old);
          }
        }
        nextMerchantId = newMerchant.id;
        stats.merged++;
        changes.push({ oldId: oldMerchant.id, newId: newMerchant.id, oldName: old, newName: next, action: 'merge' });
      } else if (newMerchant) {
        // New clean already has a merchant row; ensure the FK points at it.
        nextMerchantId = newMerchant.id;
      } else if (oldMerchant) {
        nextMerchantId = oldMerchant.id;
      }

      if (!dryRun && nextMerchantId !== t.merchant_id) {
        db.prepare(`UPDATE transactions SET merchant_id = ? WHERE id = ? AND user_id = ?`)
          .run(nextMerchantId, t.id, userId);
      }
    }
  });
  run();

  // 3. Re-run the rule engine for transactions that lost their
  //    category only because the merchant they pointed to was deleted
  //    in step 2. (We can't tell exactly which rows those are without
  //    a heavier diff, so we just re-resolve any transaction whose
  //    category_id is still NULL but whose description_clean was just
  //    updated.)
  if (!dryRun) {
    const dirty = db.prepare(`
      SELECT id, description_raw, description_clean, kind, amount_cents, merchant_id
      FROM transactions
      WHERE user_id = ? AND category_id IS NULL
    `).all(userId);
    for (const t of dirty) {
      const r = applyRulesToTransaction(db, userId, {
        description: t.description_raw,
        description_clean: t.description_clean,
        kind: t.kind,
      });
      if (r.category_id) {
        db.prepare(`UPDATE transactions SET category_id = ?, subcategory = ?, merchant_id = ? WHERE id = ? AND user_id = ?`)
          .run(r.category_id, r.subcategory, r.merchant_id, t.id, userId);
        stats.recategorized++;
      }
    }
  }

  stats.changes = changes;
  return stats;
}
