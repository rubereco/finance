// lib/bootstrap.js
//
// Per-user default data. When a new user registers, we copy a baseline
// set of categories and sources into their account, create a "My Rules"
// rule set, and seed it from the system defaults. The app is functional
// from day one.
//
// The defaults live in lib/seed_data.js (single source of truth, shared
// with scripts/seed.js for the legacy CLI path and the System Default
// rule set built in lib/rule_sets.js).

import { seedMyRulesFromSystem } from './rule_sets.js';
import { CATS as DEFAULT_CATEGORIES, RULES as DEFAULT_RULES } from './seed_data.js';

export { DEFAULT_RULES };

const DEFAULT_SOURCES = [
  { name: 'Trade Republic', type: 'broker', parser: 'tradeRepublic', starting_balance_cents: 0 },
  { name: 'Imagin',         type: 'bank',   parser: 'imagin',        starting_balance_cents: 0 },
  { name: 'Manual',         type: 'manual', parser: null,            starting_balance_cents: 0 },
];

/**
 * Copy the default categories, sources, and a "My Rules" set (seeded
 * from the system defaults) into the given user's account. Wrapped in
 * a single transaction so the bootstrap is atomic. The user is
 * activated on "My Rules" by default.
 */
export function bootstrapNewUser(db, userId) {
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new Error('bootstrapNewUser: userId must be a positive integer');
  }

  // Categories have UNIQUE (user_id, name, parent_id), but SQLite
  // treats NULL parent_id as distinct from every other NULL, so a
  // plain INSERT OR IGNORE on a UNIQUE conflict would let
  // duplicates through on re-run. Use a WHERE NOT EXISTS subquery
  // instead to enforce the (user_id, name) pair.
  const insertCat = db.prepare(`
    INSERT INTO categories (user_id, name, type, parent_id, color, icon, sort_order)
    SELECT @user_id, @name, @type, NULL, @color, @icon, @sort
    WHERE NOT EXISTS (
      SELECT 1 FROM categories WHERE user_id = @user_id AND name = @name
    )
  `);

  const insertSource = db.prepare(`
    INSERT INTO sources (user_id, name, type, parser, starting_balance_cents)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id, name) DO NOTHING
  `);

  const insertMyRules = db.prepare(`
    INSERT INTO rule_sets (user_id, name, is_system) VALUES (?, 'My Rules', 0)
  `);

  // Look up an existing "My Rules" id for this user if any. Used
  // both as a guard against duplicate inserts and to surface the id
  // for seedMyRulesFromSystem on re-runs.
  const findMyRules = db.prepare(`
    SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules' AND is_system = 0 LIMIT 1
  `);

  const activate = db.prepare(`
    UPDATE users SET active_rule_set_id = ? WHERE id = ?
  `);

  const tx = db.transaction(() => {
    for (const c of DEFAULT_CATEGORIES) {
      insertCat.run({ user_id: userId, name: c.name, type: c.type, color: c.color, icon: c.icon, sort: c.sort });
    }
    for (const s of DEFAULT_SOURCES) {
      insertSource.run(userId, s.name, s.type, s.parser, s.starting_balance_cents);
    }
    // Reuse the user's existing "My Rules" set if one already exists
    // (defensive re-run from migrateUserBackfill). rule_sets has no
    // UNIQUE on (user_id, name), so a second INSERT would create a
    // duplicate and break the "one My Rules" invariant.
    const existing = findMyRules.get(userId);
    const myRulesId = existing
      ? existing.id
      : insertMyRules.run(userId).lastInsertRowid;
    // seedMyRulesFromSystem itself is not idempotent (it would
    // double the rule count on a re-run), so only call it for a
    // fresh "My Rules". A user with an existing-but-empty My Rules
    // would also be safe — see lib/rule_sets.js for the design call.
    if (!existing) {
      seedMyRulesFromSystem(db, userId, myRulesId);
    }
    activate.run(myRulesId, userId);
  });
  tx();
}
