// app/routes/rules.js
// Categorisation rules, viewed in the context of a specific rule set.
// The set is selected via `?set=N` (falls back to the user's active
// set). POSTs that mutate rules are blocked when the set is the
// read-only "System Default" — the user has to duplicate it first.

import {
  listUserRuleSets, getRuleSet, getActiveRuleSetId, listRulesInSet,
  previewRuleMatches, diffSystemRulesForUser,
} from '../../lib/rule_sets.js';
import { recategorizeAll } from '../../lib/categorize.js';

export async function register(app, ctx) {
  const { db, render, viewCtx, requireAuth, csrfValid, setFlash,
          makeT, resolveLocale } = ctx;
  // Per-request t() bound to the user's locale. Used for the
  // uncategorize flash so the banner reads in the user's language.
  function tFor(req) {
    return makeT(resolveLocale({
      user: req.user, cookies: req.cookies || {}, headers: req.headers || {},
    }));
  }

  app.get('/rules', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    // ?set=N pins the view to a specific set. Default to the active one.
    const activeId = getActiveRuleSetId(db, userId);
    const setId = req.query?.set ? parseInt(req.query.set, 10) : activeId;
    const set = getRuleSet(db, userId, setId) || getRuleSet(db, userId, activeId);
    if (!set) return reply.code(404).send('No rule set available');

    // Filter form values. `q` matches pattern/category/field/type;
    // `enabled` narrows to on/off/all (default all).
    const filters = {
      q: req.query?.q ? String(req.query.q).slice(0, 100) : '',
      enabled: ['1', '0', 'all'].includes(req.query?.enabled) ? req.query.enabled : 'all',
      cat: req.query?.cat ? parseInt(req.query.cat, 10) : null,
    };
    const rules = listRulesInSet(db, userId, set.id, filters);
    const categories = db.prepare(
      `SELECT id, name, icon FROM categories WHERE user_id = ? ORDER BY sort_order, name`
    ).all(userId);
    const allSets = listUserRuleSets(db, userId);
    // Total rules in this set (unfiltered) for the "N of M" indicator.
    const setRuleCount = db.prepare(
      `SELECT COUNT(*) AS c FROM rules WHERE rule_set_id = ? AND (user_id = ? OR user_id IS NULL)`
    ).get(set.id, userId).c;
    // Pending system updates for THIS set (the one being viewed),
    // and also for the user's ACTIVE set if it differs. The banner
    // shown is for the active set, since that's the one driving
    // categorisation.
    let pendingForActive = 0;
    try {
      pendingForActive = diffSystemRulesForUser(db, userId, activeId).length;
    } catch (e) { /* system set missing — ignore */ }
    reply.type('text/html').send(render('rules', viewCtx(req, {
      title: 'Rules',
      set, rules, categories, allSets, setRuleCount,
      activeSetId: getActiveRuleSetId(db, userId),
      pendingForActive,
      filters,
    })));
  });

  app.post('/rules', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const setId = parseInt(b.rule_set_id, 10) || getActiveRuleSetId(db, userId);
    const set = getRuleSet(db, userId, setId);
    if (!set) return reply.code(404).send('Rule set not found');
    if (set.is_system) return reply.code(400).send('System set is read-only; duplicate it first.');
    const priority = parseInt(b.priority, 10) || 100;
    const matchField = String(b.match_field || 'description');
    const matchType = String(b.match_type || 'contains');
    const matchPattern = String(b.match_pattern || '').slice(0, 200);
    const setCat = b.set_category_id ? parseInt(b.set_category_id, 10) : null;
    const setSub = b.set_subcategory ? String(b.set_subcategory).slice(0, 100) : null;
    if (!matchPattern) return reply.code(400).send('Missing pattern');
    if (setCat !== null) {
      // Ownership check: the category must belong to the same user.
      const ok = db.prepare('SELECT 1 FROM categories WHERE id = ? AND user_id = ?').get(setCat, userId);
      if (!ok) return reply.code(400).send('Bad category');
    }
    db.prepare(`
      INSERT INTO rules (user_id, rule_set_id, priority, match_field, match_type, match_pattern, set_category_id, set_subcategory)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, setId, priority, matchField, matchType, matchPattern, setCat, setSub);
    reply.redirect('/rules?set=' + setId);
  });

  app.post('/rules/reapply', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const n = recategorizeAll(db, userId);
    setFlash(reply, (n === 1
      ? `Re-categorized 1 transaction.`
      : `Re-categorized ${n} transactions.`));
    reply.redirect('/rules');
  });

  // ---------- Bulk: uncategorize ----------
  //
  // Clear the user-assigned category on many transactions at once,
  // typically so the active rule set can re-fill them on the next
  // re-apply. Two scopes:
  //   scope=all       — every transaction for the user
  //   scope=category  — only transactions currently in `category_id`
  // In both cases only the user-assigned category is cleared; merchant
  // matches stay intact (they're the next layer of categorisation and
  // will re-fill `category_id` the next time the categoriser runs).
  // Lives on the Rules page because it's the inverse of re-applying
  // the active rule set.
  app.post('/rules/uncategorize', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const t = tFor(req);
    const scope = String(b.scope || '');
    if (scope !== 'all' && scope !== 'category') {
      return reply.code(400).send('Bad scope');
    }
    let result;
    if (scope === 'all') {
      result = db.prepare(`
        UPDATE transactions
        SET category_id = NULL, subcategory = NULL, updated_at = datetime('now')
        WHERE user_id = ? AND category_id IS NOT NULL
      `).run(userId);
    } else {
      const catId = parseInt(b.category_id, 10);
      if (!Number.isFinite(catId)) return reply.code(400).send('Bad category');
      // Ownership check so a user can't uncategorize another user's
      // transactions by guessing ids.
      const owns = db.prepare(
        `SELECT 1 FROM categories WHERE id = ? AND user_id = ?`
      ).get(catId, userId);
      if (!owns) return reply.code(400).send('Bad category');
      result = db.prepare(`
        UPDATE transactions
        SET category_id = NULL, subcategory = NULL, updated_at = datetime('now')
        WHERE user_id = ? AND category_id = ?
      `).run(userId, catId);
    }
    const n = result.changes;
    if (n === 0) {
      setFlash(reply, t('rules.flash.none_to_uncategorize'));
    } else if (scope === 'all') {
      setFlash(reply, t(n === 1
        ? 'rules.flash.uncategorized_all_one'
        : 'rules.flash.uncategorized_all_other', { n }));
    } else {
      const cat = db.prepare(`SELECT name FROM categories WHERE id = ? AND user_id = ?`).get(parseInt(b.category_id, 10), userId);
      setFlash(reply, t(n === 1
        ? 'rules.flash.uncategorized_in_cat_one'
        : 'rules.flash.uncategorized_in_cat_other', { n, cat: cat ? cat.name : '' }));
    }
    reply.redirect('/rules');
  });

  // JSON: preview how many of the user's transactions would match
  // a hypothetical rule. Used by the editor's "Preview" button.
  app.post('/rules/preview', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const result = previewRuleMatches(db, userId, {
      matchField:  String(b.match_field  || 'description'),
      matchType:   String(b.match_type   || 'contains'),
      matchPattern: String(b.match_pattern || ''),
      limit:       Math.min(50, parseInt(b.limit, 10) || 20),
    });
    return result;
  });

  app.post('/rules/:id/toggle', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const id = parseInt(req.params.id, 10);
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    // Only allow toggling rules in sets the user owns (not the system set).
    const r = db.prepare(`
      UPDATE rules SET enabled = 1 - enabled
      WHERE id = ? AND user_id = ?
        AND rule_set_id IN (SELECT id FROM rule_sets WHERE user_id = ? AND is_system = 0)
    `).run(id, userId, userId);
    if (r.changes === 0) return reply.code(404).send('Not found or read-only');
    reply.redirect(req.headers.referer || '/rules');
  });

  app.post('/rules/:id/delete', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const id = parseInt(req.params.id, 10);
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const r = db.prepare(`
      DELETE FROM rules
      WHERE id = ? AND user_id = ?
        AND rule_set_id IN (SELECT id FROM rule_sets WHERE user_id = ? AND is_system = 0)
    `).run(id, userId, userId);
    if (r.changes === 0) return reply.code(404).send('Not found or read-only');
    reply.redirect(req.headers.referer || '/rules');
  });
}
