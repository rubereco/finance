// lib/rule_sets.js
//
// Helpers around the `rule_sets` table. Rule sets are named, reusable
// collections of `rules`. There is exactly one "System Default" set
// per database (global, read-only). Every user starts with one
// "My Rules" set that is pre-populated from the system defaults;
// they can create more, duplicate any non-system set, activate any
// one they own, and delete any non-system set they own.
//
// All functions are pure SQL + parameterised; no business logic
// lives in routes — they all go through here.

import { DEFAULT_RULES } from './bootstrap.js';  // shared canonical defaults

// ---------------------------------------------------------------------------
// Read paths
// ---------------------------------------------------------------------------

/** Return the system set (always present after migration; null on a
 *  pre-v3 DB that hasn't migrated yet — caller should treat as fatal). */
export function getSystemRuleSet(db) {
  return db.prepare(`SELECT * FROM rule_sets WHERE is_system = 1`).get();
}

/** All sets the user can see: their own + the system set. */
export function listUserRuleSets(db, userId) {
  return db.prepare(`
    SELECT rs.id, rs.user_id, rs.name, rs.is_system,
           (SELECT COUNT(*) FROM rules WHERE rule_set_id = rs.id) AS rule_count,
           EXISTS (
             SELECT 1 FROM users
             WHERE users.id = ? AND users.active_rule_set_id = rs.id
           ) AS is_active
    FROM rule_sets rs
    WHERE rs.user_id = ? OR rs.is_system = 1
    ORDER BY rs.is_system DESC, rs.id ASC
  `).all(userId, userId);
}

/** A single set, with the user/active check baked in. */
export function getRuleSet(db, userId, setId) {
  if (!Number.isInteger(setId)) return null;
  return db.prepare(`
    SELECT * FROM rule_sets
    WHERE id = ? AND (user_id = ? OR is_system = 1)
  `).get(setId, userId);
}

/** Rules belonging to a set, joined with category info for display. */
export function listRulesInSet(db, userId, setId, filters = {}) {
  // Optional filters (all AND'ed together):
  //   q        — matches match_pattern, cat_name, match_field, match_type
  //   enabled  — "1" / "0" / "all"  (default "all")
  //   cat      — category id (only rules pointing at this category)
  const wheres = ['r.rule_set_id = ?',
    '(r.user_id = ? OR r.user_id IS NULL)'];
  const params = [setId, userId];

  if (filters.q) {
    wheres.push(`(
      UPPER(r.match_pattern) LIKE ?
      OR UPPER(IFNULL(c.name, '')) LIKE ?
      OR UPPER(r.match_field) LIKE ?
      OR UPPER(r.match_type) LIKE ?
    )`);
    const needle = '%' + String(filters.q).toUpperCase() + '%';
    params.push(needle, needle, needle, needle);
  }
  if (filters.enabled === '1') wheres.push('r.enabled = 1');
  else if (filters.enabled === '0') wheres.push('r.enabled = 0');
  if (filters.cat) { wheres.push('r.set_category_id = ?'); params.push(filters.cat); }

  return db.prepare(`
    SELECT r.id, r.priority, r.match_field, r.match_type, r.match_pattern,
           r.set_category_id, r.set_subcategory, r.enabled, r.notes,
           c.name AS cat_name, c.color AS cat_color, c.icon AS cat_icon
    FROM rules r LEFT JOIN categories c ON c.id = r.set_category_id
    WHERE ${wheres.join(' AND ')}
    ORDER BY r.priority DESC, r.id ASC
  `).all(...params);
}

/** Returns the id of the user's active rule set, falling back to
 *  their "My Rules" set, then to the system set. Always returns a
 *  valid id on a migrated DB. */
export function getActiveRuleSetId(db, userId) {
  const u = db.prepare(`SELECT active_rule_set_id FROM users WHERE id = ?`).get(userId);
  if (u && u.active_rule_set_id) {
    // Sanity check: does the active set still belong to the user?
    const own = db.prepare(`
      SELECT id FROM rule_sets WHERE id = ? AND (user_id = ? OR is_system = 1)
    `).get(u.active_rule_set_id, userId);
    if (own) return own.id;
  }
  // Fallback: "My Rules" → system
  const my = db.prepare(`
    SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules' AND is_system = 0
  `).get(userId);
  if (my) return my.id;
  const sys = getSystemRuleSet(db);
  if (sys) return sys.id;
  throw new Error(`No rule set available for user ${userId} (migration may be incomplete)`);
}

// ---------------------------------------------------------------------------
// Write paths
// ---------------------------------------------------------------------------

/** Create a new empty rule set for the user. */
export function createRuleSet(db, userId, name) {
  name = String(name || '').trim();
  if (!name) throw new Error('Rule set name is required');
  if (name.length > 80) throw new Error('Rule set name too long (max 80 chars)');
  // Block the reserved name so users don't accidentally shadow the system one.
  if (name.toLowerCase() === 'system default') {
    throw new Error('"System Default" is reserved');
  }
  // Allow duplicate names per user — sets are identified by id, not name.
  const r = db.prepare(`
    INSERT INTO rule_sets (user_id, name, is_system) VALUES (?, ?, 0)
  `).run(userId, name);
  return r.lastInsertRowid;
}

/** Rename a set the user owns (system sets are immutable). */
export function renameRuleSet(db, userId, setId, newName) {
  newName = String(newName || '').trim();
  if (!newName) throw new Error('Name is required');
  if (newName.length > 80) throw new Error('Name too long');
  const own = db.prepare(`
    UPDATE rule_sets SET name = ? WHERE id = ? AND user_id = ? AND is_system = 0
  `).run(newName, setId, userId);
  if (own.changes === 0) throw new Error('Set not found or not editable');
}

/** Delete a set the user owns. If it was the active one, fall back
 *  to "My Rules" or the system set.
 *
 *  The active-set check has to run BEFORE the DELETE: the schema
 *  declares `users.active_rule_set_id REFERENCES rule_sets(id) ON
 *  DELETE SET NULL`, so the FK fires inside the same transaction
 *  and nulls the column synchronously — making the post-DELETE
 *  fallback (the old code) unreachable. We stash the pre-delete
 *  value and run the fallback using the stashed id.
 */
export function deleteRuleSet(db, userId, setId) {
  const own = db.prepare(`
    SELECT id FROM rule_sets WHERE id = ? AND user_id = ? AND is_system = 0
  `).get(setId, userId);
  if (!own) throw new Error('Set not found or not editable');

  const tx = db.transaction(() => {
    // Stash the pre-delete value of active_rule_set_id — the FK will
    // null it during the DELETE, so we can't read it after.
    const u = db.prepare(`SELECT active_rule_set_id FROM users WHERE id = ?`).get(userId);
    const wasActive = u && u.active_rule_set_id === setId;
    // ON DELETE CASCADE on rules.rule_set_id wipes the rules with it.
    db.prepare(`DELETE FROM rule_sets WHERE id = ?`).run(setId);
    if (wasActive) {
      // Prefer the user's own "My Rules" over the system set. ORDER
      // BY: user-owned first, then system, then lowest id. The old
      // code used `is_system DESC, id ASC` which picked the system
      // set (id 1) over a user-owned My Rules every time.
      const fallback = db.prepare(`
        SELECT id FROM rule_sets
        WHERE id != ? AND (user_id = ? OR is_system = 1)
        ORDER BY (user_id = ?) DESC, is_system ASC, id ASC
        LIMIT 1
      `).get(setId, userId, userId);
      if (fallback) {
        db.prepare(`UPDATE users SET active_rule_set_id = ? WHERE id = ?`).run(fallback.id, userId);
      }
    }
  });
  tx();
}

/** Make `setId` the user's active set. The set must be either the
 *  system set or owned by the user. */
export function activateRuleSet(db, userId, setId) {
  const allowed = db.prepare(`
    SELECT id FROM rule_sets WHERE id = ? AND (user_id = ? OR is_system = 1)
  `).get(setId, userId);
  if (!allowed) throw new Error('Set not found or not visible');
  db.prepare(`UPDATE users SET active_rule_set_id = ? WHERE id = ?`).run(setId, userId);
}

/** Copy an existing set's rules into a brand-new set owned by the
 *  user. Source can be the system set, the user's "My Rules", or
 *  any other set they own. Category references are re-resolved by
 *  name so a system set (which has set_category_id=NULL) becomes a
 *  fully-categorised set in the user's own category namespace. */
export function duplicateRuleSet(db, userId, sourceSetId, newName) {
  if (!newName) throw new Error('New name is required');
  const src = getRuleSet(db, userId, sourceSetId);
  if (!src) throw new Error('Source set not found or not visible');

  const tx = db.transaction(() => {
    const newId = createRuleSet(db, userId, newName);
    // Re-resolve categories by name for the new owner. We do this
    // in JS so a NULL set_category_id (typical for system rules)
    // maps to the matching category in the user's own namespace
    // — the legacy verbatim copy left it NULL and made the rule
    // do nothing.
    const sources = db.prepare(`
      SELECT r.priority, r.match_field, r.match_type, r.match_pattern,
             r.set_subcategory, r.notes, r.enabled,
             r.imported_from_sys_id,
             c.name AS cat_name
      FROM rules r LEFT JOIN categories c ON c.id = r.set_category_id
      WHERE r.rule_set_id = ? AND (r.user_id = ? OR r.user_id IS NULL)
    `).all(sourceSetId, userId);
    const findCat = db.prepare(`
      SELECT id FROM categories WHERE user_id = ? AND name = ?
    `);
    const insert = db.prepare(`
      INSERT INTO rules (user_id, rule_set_id, priority, match_field, match_type,
                         match_pattern, set_category_id, set_subcategory, notes, enabled,
                         imported_from_sys_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Duplicating from the system set means the new copy IS an import —
    // stamp imported_from_sys_id with the source's id so the new copy
    // participates in the diff/merge flow.
    const sysSet2 = getSystemRuleSet(db);
    const isSystemSource = sysSet2 && sourceSetId === sysSet2.id;
    for (const r of sources) {
      const catId = r.cat_name ? (findCat.get(userId, r.cat_name) || null) : null;
      const importedFrom = isSystemSource ? r.id : (r.imported_from_sys_id || null);
      insert.run(userId, newId, r.priority, r.match_field, r.match_type,
                 r.match_pattern, catId && catId.id, r.set_subcategory, r.notes, r.enabled,
                 importedFrom);
    }
    return newId;
  });
  return tx();
}

/** Populate a user's "My Rules" set with the system defaults.
 *  Used on registration; the system set must already exist. */
export function seedMyRulesFromSystem(db, userId, myRulesSetId) {
  // Look up the user's category ids (which were just bootstrapped),
  // keyed by category name, so we can stamp each default rule with
  // the right set_category_id.
  const catByName = new Map(
    db.prepare(`SELECT id, name FROM categories WHERE user_id = ?`).all(userId)
        .map(c => [c.name, c.id])
  );

  // Use the rule definitions from bootstrap.js so the canonical
  // defaults stay in one place. Filter out any whose category the
  // user doesn't have (defensive — bootstrap guarantees they do).
  //
  // Stamps `imported_from_sys_id` so the diff/merge flow can later
  // tell which user rules were imported from the system. NULL = purely
  // user-created.
  const sysSet = getSystemRuleSet(db);
  const sysByFp = sysSet ? new Map(
    db.prepare(`SELECT id, match_field, match_type, match_pattern FROM rules WHERE rule_set_id = ?`)
      .all(sysSet.id)
      .map(r => [`${r.match_field}\0${r.match_type}\0${r.match_pattern}`, r.id])
  ) : new Map();
  const insert = db.prepare(`
    INSERT INTO rules (user_id, rule_set_id, priority, match_field, match_type,
                       match_pattern, set_category_id, set_subcategory, enabled,
                       imported_from_sys_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?)
  `);

  let inserted = 0;
  for (const r of DEFAULT_RULES) {
    const catId = catByName.get(r.cat);
    if (!catId) continue;
    const fp = `${r.match_field}\0${r.match_type}\0${r.match_pattern}`;
    const sysId = sysByFp.get(fp) || null;
    insert.run(userId, myRulesSetId, r.priority, r.match_field, r.match_type, r.match_pattern, catId, sysId);
    inserted++;
  }
  return inserted;
}

/** Ensure the system set has the canonical defaults. Called from
 *  the seed script and once on first boot, idempotent.
 *  @param db
 *  @param ownerId  the user_id to attach to the system rule rows.
 *  System rules are pinned to the owner because the `rules.user_id`
 *  column is `NOT NULL` (no way to express "global" via NULL). The
 *  categorizer scopes by `active_rule_set_id` and the system set is
 *  never active, so the system rules are never visible to anyone
 *  else's categorisation. */
export function seedSystemRuleSet(db, ownerId) {
  let sys = getSystemRuleSet(db);
  if (!sys) {
    db.prepare(`
      INSERT INTO rule_sets (user_id, name, is_system) VALUES (NULL, 'System Default', 1)
    `).run();
    sys = getSystemRuleSet(db);
  }
  if (!db.prepare(`SELECT 1 FROM rules WHERE rule_set_id = ? LIMIT 1`).get(sys.id)) {
    const tx = db.transaction(() => {
      const insert = db.prepare(`
        INSERT INTO rules (user_id, rule_set_id, priority, match_field, match_type,
                           match_pattern, set_category_id, set_subcategory, enabled)
        VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 1)
      `);
      for (const r of DEFAULT_RULES) {
        // System rules don't need a set_category_id at insert time —
        // users re-resolve by name when they duplicate.
        insert.run(ownerId, sys.id, r.priority, r.match_field, r.match_type, r.match_pattern);
      }
    });
    tx();
  }
}

/** Sync the System Default set with the canonical DEFAULT_RULES list.
 *  Called at server boot. Inserts new system rules, refreshes priority
 *  and notes on existing ones, and removes any system rules that are
 *  no longer in DEFAULT_RULES (their user-side imports stay untouched
 *  — they become pure user rules with no upstream link). The system
 *  set is the project's single source of truth; user customizations
 *  are never touched here. Returns { added, updated, removed }. */
export function syncSystemRuleSet(db, ownerId) {
  const sys = getSystemRuleSet(db);
  if (!sys) return { added: 0, updated: 0, removed: 0 };

  // 1. Refresh existing system rules' content from DEFAULT_RULES.
  //    Match by (match_field, match_type, match_pattern) — the
  //    content fingerprint. If a DEFAULT_RULES entry has the same
  //    fp as an existing system rule, update priority + notes in
  //    place. This keeps system rule ids stable so user imports
  //    stay linked via imported_from_sys_id.
  const byFp = new Map();
  for (const r of DEFAULT_RULES) {
    byFp.set(fp(r), r);
  }
  const existing = db.prepare(`
    SELECT id, match_field, match_type, match_pattern, priority, notes
    FROM rules WHERE rule_set_id = ?
  `).all(sys.id);

  let added = 0, updated = 0, removed = 0;
  const updateStmt = db.prepare(`
    UPDATE rules SET priority = ?, notes = ? WHERE id = ?
  `);
  const insertStmt = db.prepare(`
    INSERT INTO rules (user_id, rule_set_id, priority, match_field,
                       match_type, match_pattern, set_category_id,
                       set_subcategory, enabled, notes)
    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 1, ?)
  `);
  const seenSysIds = new Set();
  const tx = db.transaction(() => {
    for (const row of existing) {
      const k = fp(row);
      const def = byFp.get(k);
      if (def) {
        seenSysIds.add(row.id);
        if (row.priority !== def.priority || row.notes !== (def.notes || null)) {
          updateStmt.run(def.priority, def.notes || null, row.id);
          updated++;
        }
      }
    }
    // 2. Insert new system rules not already present.
    for (const r of DEFAULT_RULES) {
      const k = fp(r);
      const present = existing.some(row => fp(row) === k);
      if (!present) {
        // user_id is NOT NULL on rules. The system set's rules are
        // owned by the same owner the rest of the boot path uses.
        // They're never visible in user-facing lists (the system set
        // is never active), so this is purely a schema constraint
        // workaround.
        const res = insertStmt.run(ownerId, sys.id, r.priority, r.match_field, r.match_type, r.match_pattern, r.notes || null);
        seenSysIds.add(res.lastInsertRowid);
        added++;
      }
    }
    // 3. Remove any system rules not in DEFAULT_RULES. Their
    //    imported_from_sys_id links in user rules will become NULL
    //    via ON DELETE SET NULL — those user rules are kept as
    //    pure user creations.
    const removeStmt = db.prepare(`DELETE FROM rules WHERE id = ?`);
    for (const row of existing) {
      if (!seenSysIds.has(row.id)) {
        removeStmt.run(row.id);
        removed++;
      }
    }
  });
  tx();
  return { added, updated, removed };
}

/** Count the number of system rules a given user set is missing.
 *  Used by the /rule-sets index to show a "Pull defaults (N new)"
 *  button. Only counts rules not already linked via
 *  imported_from_sys_id. */
export function countPullableSystemRules(db, setId) {
  if (!Number.isInteger(setId) || setId <= 0) return 0;
  const sys = getSystemRuleSet(db);
  if (!sys) return 0;
  // Total system rules
  const total = db.prepare(
    `SELECT COUNT(*) AS c FROM rules WHERE rule_set_id = ?`
  ).get(sys.id).c;
  // Already imported by this set
  const imported = db.prepare(
    `SELECT COUNT(DISTINCT imported_from_sys_id) AS c FROM rules
     WHERE rule_set_id = ? AND imported_from_sys_id IS NOT NULL`
  ).get(setId).c;
  return Math.max(0, total - imported);
}

/** Pull all system rules into a user's custom set. Rules the user
 *  already has (tracked via imported_from_sys_id) are skipped, so
 *  customizations are preserved and no duplicates are created.
 *  Returns the number of rules added. The set must belong to the
 *  user; system sets are rejected (the system set is the source
 *  of truth, not a consumer). */
export function pullSystemRulesIntoSet(db, userId, setId) {
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new Error('pullSystemRulesIntoSet: userId is required');
  }
  if (!Number.isInteger(setId) || setId <= 0) {
    throw new Error('pullSystemRulesIntoSet: setId is required');
  }
  const set = db.prepare(
    `SELECT * FROM rule_sets WHERE id = ? AND user_id = ? AND is_system = 0`
  ).get(setId, userId);
  if (!set) throw new Error('pullSystemRulesIntoSet: set not found or is system');

  const sys = getSystemRuleSet(db);
  if (!sys) throw new Error('pullSystemRulesIntoSet: no system set');

  const alreadyImported = new Set(
    db.prepare(`
      SELECT DISTINCT imported_from_sys_id AS sid FROM rules
      WHERE rule_set_id = ? AND imported_from_sys_id IS NOT NULL
    `).all(setId).map(r => r.sid)
  );

  const insert = db.prepare(`
    INSERT INTO rules (user_id, rule_set_id, priority, match_field, match_type,
                       match_pattern, set_category_id, set_subcategory,
                       enabled, notes, imported_from_sys_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let added = 0;
  const tx = db.transaction(() => {
    const sysRules = db.prepare(`
      SELECT id, priority, match_field, match_type, match_pattern,
             set_category_id, set_subcategory, enabled, notes
      FROM rules WHERE rule_set_id = ?
    `).all(sys.id);
    for (const r of sysRules) {
      if (alreadyImported.has(r.id)) continue;
      // Resolve category by name. System rules have set_category_id=NULL
      // (they're templates), so we look up the user's category by the
      // DEFAULT_RULES name. Falls back to NULL if the user hasn't
      // created the category yet.
      let catId = r.set_category_id;
      const def = DEFAULT_RULES.find(d => fp(d) === fp(r));
      if (def && def.cat) {
        const userCat = db.prepare(
          `SELECT id FROM categories WHERE user_id = ? AND name = ?`
        ).get(userId, def.cat);
        if (userCat) catId = userCat.id;
      }
      insert.run(
        userId, setId, r.priority, r.match_field, r.match_type, r.match_pattern,
        catId, r.set_subcategory, r.enabled, r.notes, r.id
      );
      added++;
    }
  });
  tx();
  return added;
}

/** Re-apply rules in a given set against all the user's transactions
 *  that don't already have a user-set category. Mirrors the v1
 *  recategorizeAll but scopes to one rule set, so the user can
 *  preview a set's behaviour before activating it. */
export function refilterWithSet(db, userId, setId, { dryRun = false } = {}) {
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new Error('refilterWithSet: userId is required');
  }
  if (!Number.isInteger(setId) || setId <= 0) {
    throw new Error('refilterWithSet: setId is required');
  }
  // Pull all enabled rules in the set, ordered.
  const rules = db.prepare(`
    SELECT id, match_field, match_type, match_pattern, set_category_id, set_subcategory
    FROM rules
    WHERE rule_set_id = ? AND enabled = 1
    ORDER BY priority DESC, id ASC
  `).all(setId);
  if (rules.length === 0) return { changed: 0, would_change: 0, matched_rules: {} };

  const txs = db.prepare(`
    SELECT id, description_raw, description_clean, kind, amount_cents, merchant_id, category_id
    FROM transactions WHERE user_id = ?
  `).all(userId);

  const upd = db.prepare(`
    UPDATE transactions SET category_id = ?, subcategory = ?, updated_at = datetime('now')
    WHERE user_id = ? AND id = ?
  `);

  let changed = 0;
  const matched_rules = {};  // rule_id → how many transactions it would/did match

  const runOne = db.transaction((t) => {
    // Skip transactions the user manually categorized. Skip those
    // with a merchant_id (the merchant overrides rules).
    if (t.merchant_id) return false;
    if (t.category_id) return false;
    const clean = (t.description_clean || t.description_raw || '').toUpperCase().trim();
    for (const r of rules) {
      const field = r.match_field === 'kind' ? (t.kind || '') : clean;
      if (matchRule(field, r.match_type, r.match_pattern)) {
        matched_rules[r.id] = (matched_rules[r.id] || 0) + 1;
        if (!dryRun) {
          upd.run(r.set_category_id, r.set_subcategory, userId, t.id);
        }
        return true;
      }
    }
    return false;
  });

  for (const t of txs) {
    if (runOne(t)) changed++;
  }
  return { changed, would_change: changed, matched_rules };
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

/**
 * Show which of the user's transactions would be (re)categorised by
 * a hypothetical rule BEFORE they save it. Used by the "Preview"
 * button on the rule editor. Returns the first `limit` matches with
 * the current category, plus a count of total matches.
 *
 * `matchField` is the field on the transaction ('description' or
 * 'kind'). `matchType` is one of equals/starts_with/contains/regex.
 * `matchPattern` is the literal or regex to test against.
 */
export function previewRuleMatches(db, userId, { matchField, matchType, matchPattern, limit = 20 }) {
  if (!userId || !matchField || !matchType || matchPattern == null) {
    return { matches: [], total: 0, error: 'Missing required field' };
  }
  if (!['description', 'kind'].includes(matchField)) {
    return { matches: [], total: 0, error: `Unsupported match_field: ${matchField}` };
  }
  // For regex, validate the pattern first so we don't 500.
  if (matchType === 'regex') {
    try { new RegExp(matchPattern, 'i'); }
    catch (e) { return { matches: [], total: 0, error: 'Invalid regex: ' + e.message }; }
  }
  const col = matchField === 'description' ? 'description_clean' : 'kind';
  // Pull all transactions for the user and apply matchRule in JS so
  // the case-insensitive / regex semantics are identical to the
  // categorizer. Capped at 5000 to keep this fast. We need to select
  // `description_clean` (the column the categorizer matches against)
  // — not `description_raw`, which preserves the original casing
  // and is therefore a much weaker match.
  const all = db.prepare(`
    SELECT t.id, date(t.occurred_at) AS date, t.description_raw AS description,
           t.description_clean, t.amount_cents, t.kind, t.category_id, c.name AS cat_name
    FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.user_id = ?
    ORDER BY t.occurred_at DESC, t.id DESC
    LIMIT 5000
  `).all(userId);
  const matched = [];
  for (const t of all) {
    if (matchRule(t[col], matchType, matchPattern)) matched.push(t);
  }
  return {
    matches: matched.slice(0, limit),
    total: matched.length,
    error: null,
  };
}

// ===========================================================================
// System-merge diff / apply
// ===========================================================================
//
// The "auto-merge on boot" model (the retired `topUpAllUsersWithDefaults`)
// was replaced by an explicit, user-driven merge flow:
//
//   1. The system set is the single source of truth. Updating it doesn't
//      auto-propagate to users.
//   2. Each user rule is stamped with `imported_from_sys_id` when it
//      comes from the system (NULL = purely user-created).
//   3. `diffSystemRulesForUser(userId, setId)` returns a non-destructive
//      diff: { kind: 'add' | 'conflict' | 'remove', sys, user }.
//      Identical rules never appear in the diff — they're already in sync.
//   4. `applySystemRuleMerge(userId, setId, decisions)` applies the
//      user's resolutions in a single transaction.
//
// This keeps user customizations 100% preserved by default (the default
// resolution for `conflict` is "keep yours"), makes every change reviewable,
// and means a rules update is O(1) in user count — only the system set row
// changes; users see the diff when they next visit /rule-sets/:id/merge.

/** Stable fingerprint for a rule's "what does it match" identity. */
function fp(r) { return `${r.match_field}\0${r.match_type}\0${r.match_pattern}`; }

/** Are two rules content-equal? Assumes the system side has already
 *  had its category resolved to the user's namespace (i.e. both sides
 *  have a real `set_category_id`). */
function rulesContentEqual(a, b) {
  return a.priority      === b.priority
      && a.match_field   === b.match_field
      && a.match_type    === b.match_type
      && a.match_pattern === b.match_pattern
      && a.set_category_id === b.set_category_id
      && (a.set_subcategory || null) === (b.set_subcategory || null)
      && (a.notes || null) === (b.notes || null)
      && !!a.enabled === !!b.enabled;
}

/** Resolve a system rule's category name to the user's category id.
 *  Tries (in order): the rule's own `cat_name` (set by the diff
 *  function from DEFAULT_RULES), then a DEFAULT_RULES lookup by
 *  fingerprint, then null. The fingerprint fallback covers rules
 *  that exist in the system set but aren't in DEFAULT_RULES (e.g.
 *  admin-added rules via /rules on the system set, if ever). */
function resolveCategoryId(db, userId, sysRule) {
  const candidates = [];
  if (sysRule.cat_name) candidates.push(sysRule.cat_name);
  const fromDefaults = DEFAULT_RULES.find(r =>
    r.match_field   === sysRule.match_field &&
    r.match_type    === sysRule.match_type &&
    r.match_pattern === sysRule.match_pattern
  );
  if (fromDefaults) candidates.push(fromDefaults.cat);
  for (const name of candidates) {
    const row = db.prepare(`SELECT id FROM categories WHERE user_id = ? AND name = ?`)
      .get(userId, name);
    if (row) return row.id;
  }
  return null;
}

/**
 * Compute the diff between the current system set and one of the user's
 * rule sets. Returns an array of:
 *
 *   { kind: 'add',      sys: <systemRule>, user: null }
 *   { kind: 'conflict', sys: <systemRule>, user: <userRule> }
 *   { kind: 'remove',   sys: null,         user: <userRule> }
 *
 * Identical rules are NOT returned — they're already aligned and would
 * just be noise in the UI. Pure user creations (no `imported_from_sys_id`)
 * are out of scope for the merge.
 *
 * Read-only; safe to call from a GET handler.
 */
export function diffSystemRulesForUser(db, userId, setId) {
  const sys = getSystemRuleSet(db);
  if (!sys) throw new Error('No system rule set — migration incomplete');

  // Current system rules. The system set stores `set_category_id =
  // NULL` (rules are templates — categories are resolved at
  // duplication time). To compare against the user side, we look
  // up the canonical category name from `DEFAULT_RULES` by
  // fingerprint and attach it as `cat_name`.
  const sysByFpName = new Map(
    DEFAULT_RULES.map(r => [`${r.match_field}\0${r.match_type}\0${r.match_pattern}`, r.cat])
  );
  const sysRulesRaw = db.prepare(`
    SELECT id, priority, match_field, match_type, match_pattern,
           set_category_id, set_subcategory, enabled, notes
    FROM rules WHERE rule_set_id = ?
  `).all(sys.id);
  const sysRules = sysRulesRaw.map(r => ({
    ...r,
    cat_name: sysByFpName.get(fp(r)) || null,
  }));

  // User's rules in this set that came from the system.
  const userImports = db.prepare(`
    SELECT r.id, r.priority, r.match_field, r.match_type, r.match_pattern,
           r.set_category_id, r.set_subcategory, r.enabled, r.notes,
           r.imported_from_sys_id,
           c.name AS cat_name
    FROM rules r LEFT JOIN categories c ON c.id = r.set_category_id
    WHERE r.user_id = ? AND r.rule_set_id = ? AND r.imported_from_sys_id IS NOT NULL
  `).all(userId, setId);

  const userBySysId = new Map();
  for (const u of userImports) {
    // Group by imported_from_sys_id so duplicate imports (old data
    // from the retired auto-topUp) are handled correctly: the first
    // is the "primary" for content comparison; the rest are dupes
    // we mark as seen so they don't show up as "system removed."
    const list = userBySysId.get(u.imported_from_sys_id) || [];
    list.push(u);
    userBySysId.set(u.imported_from_sys_id, list);
  }

  // Avoid duplicates: if the user already has a rule with this
  // fingerprint under a different imported_from_sys_id, don't
  // suggest adding the system version (it would create a dup).
  const userFps = new Set(userImports.map(fp));

  const changes = [];
  const seenUserIds = new Set();

  for (const sysRule of sysRules) {
    const dupes = userBySysId.get(sysRule.id);
    if (!dupes) {
      if (userFps.has(fp(sysRule))) continue;
      changes.push({ kind: 'add', sys: sysRule, user: null });
      continue;
    }
    // All user rules importing from this system rule are "seen" —
    // they aren't system removals, they're just dupes from old data.
    for (const d of dupes) seenUserIds.add(d.id);
    // Pick the first dupe as the "primary" for conflict detection.
    const primary = dupes[0];
    const sysCatId = resolveCategoryId(db, userId, sysRule);
    const sysRuleForCompare = { ...sysRule, set_category_id: sysCatId };
    if (rulesContentEqual(primary, sysRuleForCompare)) continue;
    changes.push({ kind: 'conflict', sys: sysRule, user: primary });
  }

  for (const u of userImports) {
    if (!seenUserIds.has(u.id)) {
      changes.push({ kind: 'remove', sys: null, user: u });
    }
  }
  return changes;
}

/**
 * Apply a list of user decisions from the merge page. Each decision is:
 *
 *   { sysId, userId, kind,
 *     action: 'take_system' | 'keep_yours' | 'delete' | 'edit' | 'skip',
 *     edit?: { priority, match_field, match_type, match_pattern,
 *              set_category_id, set_subcategory, notes, enabled } }
 *
 * `sysId` and `userId` are the ids of the system/user rules involved.
 * Re-fetches the live rows inside the transaction so the user can't act
 * on stale data. Wrapped in a transaction so partial resolutions can't
 * leave the set half-merged.
 */
export function applySystemRuleMerge(db, userId, setId, decisions) {
  if (!Array.isArray(decisions)) throw new Error('decisions must be an array');
  const sys = getSystemRuleSet(db);
  if (!sys) throw new Error('No system rule set');

  const tx = db.transaction(() => {
    for (const d of decisions) {
      if (!d || !d.action) continue;
      const userRule = d.userId
        ? db.prepare(`SELECT * FROM rules WHERE id = ? AND user_id = ? AND rule_set_id = ?`)
            .get(d.userId, userId, setId)
        : null;
      const sysRule = d.sysId
        ? db.prepare(`SELECT r.*, c.name AS cat_name
                      FROM rules r LEFT JOIN categories c ON c.id = r.set_category_id
                      WHERE r.id = ? AND r.rule_set_id = ?`)
            .get(d.sysId, sys.id)
        : null;

      switch (d.action) {
        case 'take_system': {
          if (!sysRule) continue;
          if (userRule) {
            const catId = resolveCategoryId(db, userId, sysRule);
            db.prepare(`
              UPDATE rules SET priority = ?, match_field = ?, match_type = ?,
                               match_pattern = ?, set_category_id = ?,
                               set_subcategory = ?, notes = ?, enabled = ?,
                               imported_from_sys_id = ?
              WHERE id = ? AND user_id = ?
            `).run(sysRule.priority, sysRule.match_field, sysRule.match_type,
                   sysRule.match_pattern, catId, sysRule.set_subcategory,
                   sysRule.notes, sysRule.enabled ? 1 : 0, sysRule.id,
                   userRule.id, userId);
          } else {
            const catId = resolveCategoryId(db, userId, sysRule);
            db.prepare(`
              INSERT INTO rules (user_id, rule_set_id, priority, match_field, match_type,
                                 match_pattern, set_category_id, set_subcategory, notes,
                                 enabled, imported_from_sys_id)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(userId, setId, sysRule.priority, sysRule.match_field,
                   sysRule.match_type, sysRule.match_pattern, catId,
                   sysRule.set_subcategory, sysRule.notes, sysRule.enabled ? 1 : 0,
                   sysRule.id);
          }
          break;
        }
        case 'keep_yours': {
          if (!userRule) continue;
          if (sysRule) {
            db.prepare(`UPDATE rules SET imported_from_sys_id = ? WHERE id = ? AND user_id = ?`)
              .run(sysRule.id, userRule.id, userId);
          }
          // For `remove` kind with keep_yours: rule becomes a pure
          // user rule. Clear the import link so the diff doesn't
          // keep flagging it as a system removal next time.
          if (d.kind === 'remove') {
            db.prepare(`UPDATE rules SET imported_from_sys_id = NULL WHERE id = ? AND user_id = ?`)
              .run(userRule.id, userId);
          }
          break;
        }
        case 'delete': {
          if (userRule) {
            db.prepare(`DELETE FROM rules WHERE id = ? AND user_id = ?`).run(userRule.id, userId);
          }
          break;
        }
        case 'edit': {
          if (!userRule) continue;
          const e = d.edit;
          if (!e || !e.match_pattern) continue;
          db.prepare(`
            UPDATE rules SET priority = ?, match_field = ?, match_type = ?,
                             match_pattern = ?, set_category_id = ?,
                             set_subcategory = ?, notes = ?, enabled = ?
            WHERE id = ? AND user_id = ?
          `).run(parseInt(e.priority, 10) || 100, e.match_field || 'description',
                 e.match_type || 'contains', String(e.match_pattern).slice(0, 200),
                 e.set_category_id ? parseInt(e.set_category_id, 10) : null,
                 e.set_subcategory ? String(e.set_subcategory).slice(0, 100) : null,
                 e.notes ? String(e.notes).slice(0, 500) : null,
                 e.enabled ? 1 : 0, userRule.id, userId);
          break;
        }
        // 'skip' — do nothing, the change stays pending for next time.
      }
    }
  });
  tx();
}

// ===========================================================================
// Retired: auto-merge on boot
// ===========================================================================
//
// `topUpAllUsersWithDefaults` was the old "auto-merge" path — it ran on
// every server boot to add missing default rules to each user's "My Rules"
// set. It was retired in favour of the explicit diff/apply flow above
// (`diffSystemRulesForUser` / `applySystemRuleMerge`). Auto-merging silently
// overwrote or duplicated rules whenever the user had touched them, which
// made system updates feel unpredictable. The new flow is user-driven and
// 100% preserves customizations by default.
//
// The function body that used to live here is preserved commented-out for
// historical reference; do not uncomment — it depends on the old
// content-based dedup key and will not behave correctly with the new model.

/**
 * For each user, make sure their "My Rules" set contains every rule
 * from `seed_data.js`. Idempotent: existing rules (same match_field,
 * match_type, match_pattern, set_category_id) are left alone.
 *
 * This is the migration path for users who registered before the
 * full rule pack landed — they got 21 starter rules, and we want
 * them to also have the 118-rule rich set so the user experience
 * matches a brand-new registration. Run on every boot.
 *
 * RETIRED — see the diff/apply flow at the top of this section.
 * Kept as a stub that throws so any forgotten import fails loudly
 * instead of silently doing the wrong thing.
 */
export function topUpAllUsersWithDefaults(db) {
  throw new Error(
    'topUpAllUsersWithDefaults is retired. Use diffSystemRulesForUser / ' +
    'applySystemRuleMerge (the user-driven merge flow) instead.'
  );
  /* RETIRED BODY — DO NOT USE — preserved for historical reference
  // ... original implementation, content-based dedup, unsafe with user customizations ...
  */
}
