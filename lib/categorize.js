// lib/categorize.js
// Given a parsed transaction, decide its category.
// Order:
//   1. merchants.name = clean(description)  → if found, use merchant's category
//   2. rules in the user's *active* rule set, in priority order
//   3. else: NULL (uncategorized)
//
// All queries scope by user_id so a user's rules/merchants are isolated.

import { getActiveRuleSetId } from './rule_sets.js';

export function applyRulesToTransaction(db, userId, tx) {
  // tx: { description, kind, amount_cents, ... } — description_clean should already be set by caller
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new Error('applyRulesToTransaction: userId is required');
  }

  // Step 1: merchant lookup
  const clean = (tx.description_clean || tx.description || '').toUpperCase().trim();
  if (clean) {
    const m = db.prepare(`SELECT id, category_id, subcategory FROM merchants WHERE user_id = ? AND name = ?`).get(userId, clean);
    if (m && m.category_id) {
      return { merchant_id: m.id, category_id: m.category_id, subcategory: m.subcategory || null };
    }
  }

  // Step 2: rules from the user's active rule set. A null
  // rule_set_id on a rule means it predates the rule-set feature
  // — we still honour those (legacy safety net).
  const setId = getActiveRuleSetId(db, userId);
  const rules = db.prepare(`
    SELECT id, match_field, match_type, match_pattern, set_category_id, set_subcategory
    FROM rules
    WHERE user_id = ? AND enabled = 1
      AND (rule_set_id = ? OR (rule_set_id IS NULL AND ? IS NOT NULL))
    ORDER BY priority DESC, id ASC
  `).all(userId, setId, setId);

  for (const r of rules) {
    const field = r.match_field === 'kind' ? (tx.kind || '') : clean;
    if (matchRule(field, r.match_type, r.match_pattern)) {
      return {
        merchant_id: null,
        category_id: r.set_category_id,
        subcategory: r.set_subcategory || null,
        rule_id: r.id,
      };
    }
  }
  return { merchant_id: null, category_id: null, subcategory: null };
}

function matchRule(value, type, pattern) {
  if (!value) return false;
  const v = String(value);
  const p = String(pattern);
  switch (type) {
    case 'equals':      return v.toUpperCase() === p.toUpperCase();
    case 'starts_with': return v.toUpperCase().startsWith(p.toUpperCase());
    case 'contains':    return v.toUpperCase().includes(p.toUpperCase());
    case 'regex': {
      try { return new RegExp(p, 'i').test(v); }
      catch { return false; }
    }
    default: return false;
  }
}

/** Re-categorize ALL of this user's transactions using the user's
 *  currently-active rule set. Used when a rule is added/edited.
 *  Honours user-set categories (never overwrites them) and merchant
 *  overrides. */
export function recategorizeAll(db, userId) {
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new Error('recategorizeAll: userId is required');
  }
  const setId = getActiveRuleSetId(db, userId);
  const rules = db.prepare(`
    SELECT id, match_field, match_type, match_pattern, set_category_id, set_subcategory
    FROM rules
    WHERE user_id = ? AND enabled = 1
      AND (rule_set_id = ? OR (rule_set_id IS NULL AND ? IS NOT NULL))
    ORDER BY priority DESC, id ASC
  `).all(userId, setId, setId);

  const txs = db.prepare(`
    SELECT id, description_raw, description_clean, kind, amount_cents, merchant_id, category_id
    FROM transactions
    WHERE user_id = ?
  `).all(userId);
  const upd = db.prepare(`
    UPDATE transactions SET category_id = ?, subcategory = ?, updated_at = datetime('now')
    WHERE user_id = ? AND id = ?
  `);
  let changed = 0;
  const apply = db.transaction(() => {
    for (const t of txs) {
      if (t.merchant_id) continue;
      if (t.category_id) continue;     // user-set, leave alone
      const clean = (t.description_clean || t.description_raw || '').toUpperCase().trim();
      for (const r of rules) {
        const field = r.match_field === 'kind' ? (t.kind || '') : clean;
        if (matchRule(field, r.match_type, r.match_pattern)) {
          upd.run(r.set_category_id, r.set_subcategory, userId, t.id);
          changed++;
          break;
        }
      }
    }
  });
  apply();
  return changed;
}
