// app/routes/rule_sets.js
// "Rule profiles" — named groups of rules, with exactly one active
// per user. The system set is global and read-only; users duplicate
// it to customise.
//
// Re-filter is the dry-run/commit flow: it walks the user's
// uncategorised transactions and applies a specific set's rules
// WITHOUT flipping the active pointer. Use the "Activate" button to
// make a set the canonical one.
//
// The merge flow (`/rule-sets/:id/merge` and `/merge/apply`) is the
// user-driven path for picking up system-side changes. The system
// set is the single source of truth; updating it doesn't auto-
// propagate — users visit the merge page to see the diff and pick
// their resolutions.

import {
  listUserRuleSets, getRuleSet, getActiveRuleSetId, createRuleSet,
  deleteRuleSet, activateRuleSet, duplicateRuleSet, refilterWithSet,
  countPullableSystemRules, pullSystemRulesIntoSet,
  diffSystemRulesForUser, applySystemRuleMerge,
} from '../../lib/rule_sets.js';
import {
  renderMergeSummary, renderMergeItems, renderMergeFooter, renderNothingToDo,
} from '../../lib/merge_view.js';

export async function register(app, ctx) {
  const { db, render, viewCtx, requireAuth, csrfValid, setFlash, makeT, resolveLocale } = ctx;
  function tFor(req) {
    return makeT(resolveLocale({
      user: req.user, cookies: req.cookies || {}, headers: req.headers || {},
    }));
  }

  // ---------- List / manage ----------

  app.get('/rule-sets', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const sets = listUserRuleSets(db, userId);
    const activeId = getActiveRuleSetId(db, userId);
    // For each non-system set, count how many new system defaults
    // it could pull. Drives the "Pull defaults (N new)" button on
    // the index page. System set is skipped (read-only, and is the
    // source of truth, not a consumer).
    const pullCounts = new Map();
    for (const s of sets) {
      if (s.is_system) { pullCounts.set(s.id, 0); continue; }
      try {
        pullCounts.set(s.id, countPullableSystemRules(db, s.id));
      } catch (e) {
        pullCounts.set(s.id, 0);
      }
    }
    reply.type('text/html').send(render('rule_sets', viewCtx(req, {
      title: 'Rule sets',
      sets, activeId, pullCounts,
    })));
  });

  app.post('/rule-sets', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    try {
      const id = createRuleSet(db, userId, b.name);
      // Drop the user straight into the rule editor for the new set.
      return reply.redirect('/rules?set=' + id);
    } catch (e) {
      setFlash(reply, e.message);
      return reply.redirect('/rule-sets');
    }
  });

  app.post('/rule-sets/duplicate', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const t = tFor(req);
    try {
      const sourceId = parseInt(b.source_id, 10);
      const newName = String(b.name || '').trim();
      if (!sourceId || !newName) {
        setFlash(reply, t('rule_sets.flash.missing_fields'));
        return reply.redirect('/rule-sets');
      }
      const newId = duplicateRuleSet(db, userId, sourceId, newName);
      // Jump straight to editing the copy.
      return reply.redirect('/rules?set=' + newId);
    } catch (e) {
      setFlash(reply, e.message);
      return reply.redirect('/rule-sets');
    }
  });

  // ---------- Mutate one set ----------

  app.post('/rule-sets/:id/activate', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const id = parseInt(req.params.id, 10);
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const t = tFor(req);
    try {
      activateRuleSet(db, userId, id);
      setFlash(reply, t('rule_sets.flash.active_updated'));
    } catch (e) {
      setFlash(reply, e.message);
    }
    reply.redirect(req.headers.referer || '/rule-sets');
  });

  app.post('/rule-sets/:id/delete', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const id = parseInt(req.params.id, 10);
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const t = tFor(req);
    try {
      deleteRuleSet(db, userId, id);
      setFlash(reply, t('rule_sets.flash.deleted'));
    } catch (e) {
      setFlash(reply, e.message);
    }
    reply.redirect('/rule-sets');
  });

  // Re-filter: test a specific rule set against existing transactions
  // WITHOUT making it active. Always dry-run by default — the user
  // must confirm to commit changes.
  app.post('/rule-sets/:id/refilter', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const id = parseInt(req.params.id, 10);
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const set = getRuleSet(db, userId, id);
    if (!set) return reply.code(404).send('Not found');
    const commit = b.commit === '1';
    const t = tFor(req);
    try {
      const result = refilterWithSet(db, userId, id, { dryRun: !commit });
      if (commit) {
        setFlash(reply, t(result.changed === 1
          ? 'rule_sets.flash.refilter_committed_one'
          : 'rule_sets.flash.refilter_committed_other', { name: set.name, n: result.changed }));
      } else {
        setFlash(reply, t('rule_sets.flash.refilter_preview', { n: result.would_change, name: set.name }));
      }
    } catch (e) {
      setFlash(reply, t('rule_sets.flash.refilter_failed', { error: e.message }));
    }
    reply.redirect(req.headers.referer || '/rule-sets');
  });

  // Pull all new system defaults into a user's custom set. Rules
  // the user already has (tracked via imported_from_sys_id) are
  // skipped, so customizations and category choices are preserved
  // and no duplicates are created. This is the opt-in, non-
  // invasive way to pick up new system rules — no diff UI, no
  // review queue. The system set itself is auto-updated at boot.
  app.post('/rule-sets/:id/pull-system', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const id = parseInt(req.params.id, 10);
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const set = getRuleSet(db, userId, id);
    if (!set) return reply.code(404).send('Not found');
    if (set.is_system) return reply.code(400).send('System set is read-only');
    const t = tFor(req);
    try {
      const added = pullSystemRulesIntoSet(db, userId, id);
      if (added === 0) {
        setFlash(reply, t('rule_sets.flash.pull_none', { name: set.name }));
      } else {
        setFlash(reply, t(added === 1
          ? 'rule_sets.flash.pull_added_one'
          : 'rule_sets.flash.pull_added_other', { n: added, name: set.name }));
      }
    } catch (e) {
      setFlash(reply, t('rule_sets.flash.pull_failed', { error: e.message }));
    }
    reply.redirect('/rule-sets');
  });

  // ---------- System-merge flow (opt-in for power users) ----------
  //
  // The system set is the single source of truth. When it changes
  // (new rule, edited rule, removed rule), users see a diff on
  // /rule-sets/:id/merge and pick their resolutions: take_system,
  // keep_yours, delete, edit, or skip. The default for `conflict`
  // is "keep yours" — the user is always in the driver's seat.

  // GET: show the diff for the user to review.
  app.get('/rule-sets/:id/merge', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const id = parseInt(req.params.id, 10);
    const set = getRuleSet(db, userId, id);
    if (!set) return reply.code(404).send('Not found');
    if (set.is_system) return reply.code(400).send('System set is read-only — duplicate it first.');
    const t = tFor(req);

    let changes;
    try {
      changes = diffSystemRulesForUser(db, userId, id);
    } catch (e) {
      setFlash(reply, t('rule_set_merge.merge_failed', { error: e.message }));
      return reply.redirect('/rule-sets');
    }
    const categories = db.prepare(
      `SELECT id, name, icon, color FROM categories WHERE user_id = ? ORDER BY sort_order, name`
    ).all(userId);

    const byKind = { add: 0, conflict: 0, remove: 0 };
    for (const c of changes) byKind[c.kind] = (byKind[c.kind] || 0) + 1;

    // Pre-render the merge UI server-side. The template engine in
    // app/render.js can't handle nested template literals or `}}` in
    // JS expressions, so the complex HTML lives in lib/merge_view.js
    // and we just inject the rendered strings here.
    const summaryHtml = renderMergeSummary(byKind, t);
    const itemsHtml = changes.length === 0
      ? ''
      : renderMergeItems(changes, t);
    const footerHtml = changes.length === 0 ? '' : renderMergeFooter(t, id);
    const nothingToDoHtml = changes.length === 0 ? renderNothingToDo(t) : '';
    const changesJson = JSON.stringify(changes);

    reply.type('text/html').send(render('rule_set_merge', viewCtx(req, {
      title: t('rule_set_merge.title', { name: set.name }),
      set, categories, byKind, changes,
      summaryHtml, itemsHtml, footerHtml, nothingToDoHtml, changesJson,
    })));
  });

  // POST: apply the user's resolutions in a single transaction.
  // Body: decisions = JSON-stringified array of
  //   { sysId, userId, kind, action, edit? }
  // Re-fetches live data inside the apply function; safe to send
  // decisions for rules that no longer exist (they're skipped).
  app.post('/rule-sets/:id/merge/apply', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const id = parseInt(req.params.id, 10);
    const set = getRuleSet(db, userId, id);
    if (!set) return reply.code(404).send('Not found');
    if (set.is_system) return reply.code(400).send('System set is read-only');
    if (!csrfValid(req, req.body?._csrf)) return reply.code(403).send('Bad CSRF');
    const t = tFor(req);

    let decisions;
    try {
      decisions = JSON.parse(req.body?.decisions || '[]');
      if (!Array.isArray(decisions)) throw new Error('decisions must be an array');
    } catch (e) {
      return reply.code(400).send('Bad payload: ' + e.message);
    }
    try {
      applySystemRuleMerge(db, userId, id, decisions);
      const actedOn = decisions.filter(d => d.action && d.action !== 'skip').length;
      setFlash(reply, t(actedOn === 1
        ? 'rule_sets.flash.apply_one'
        : 'rule_sets.flash.apply_other', { n: actedOn }));
    } catch (e) {
      setFlash(reply, t('rule_sets.flash.merge_failed', { error: e.message }));
    }
    reply.redirect('/rule-sets/' + id + '/merge');
  });
}
