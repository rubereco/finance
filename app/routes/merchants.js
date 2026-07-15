// app/routes/merchants.js
// List of learned merchants (description → category mappings) and
// per-row edit. Ownership checks ensure users can only change
// their own merchant rows and re-point them only at their own
// categories.

import { recleanForUser } from '../../lib/cleanDescription.js';

export async function register(app, ctx) {
  const { db, render, viewCtx, requireAuth, csrfValid, setFlash, makeT, resolveLocale } = ctx;
  function tFor(req) {
    return makeT(resolveLocale({
      user: req.user, cookies: req.cookies || {}, headers: req.headers || {},
    }));
  }

  app.get('/merchants', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const q = req.query?.q ? String(req.query.q).slice(0, 200) : '';
    const cat = req.query?.cat ? parseInt(req.query.cat, 10) : null;
    const where = ['m.user_id = ?'];
    const params = [userId];
    if (q)  { where.push('m.name LIKE ?'); params.push('%' + q.toUpperCase() + '%'); }
    if (cat) { where.push('m.category_id = ?'); params.push(cat); }
    const rows = db.prepare(`
      SELECT m.*, c.name AS cat_name, c.color AS cat_color,
             (SELECT COUNT(*) FROM transactions t
              WHERE t.user_id = ? AND t.description_clean = m.name) AS txn_count,
             (SELECT COALESCE(SUM(t.amount_cents), 0) FROM transactions t
              WHERE t.user_id = ? AND t.description_clean = m.name) AS total_cents
      FROM merchants m LEFT JOIN categories c ON c.id = m.category_id
      WHERE ${where.join(' AND ')}
      ORDER BY txn_count DESC, m.name ASC LIMIT 200
    `).all(userId, userId, ...params);
    // Excel-style subtotal: sum only over the rows actually shown
    // above (the same WHERE + LIMIT 200). Re-using the same query
    // would be slower than wrapping as a subquery, so we SUM the
    // already-fetched rows. With LIMIT 200 this is O(200) instead
    // of O(N) — fine.
    let totals = { txn_count: 0, total_cents: 0 };
    for (const r of rows) {
      totals.txn_count   += r.txn_count;
      totals.total_cents += r.total_cents;
    }
    const total = db.prepare(
      `SELECT COUNT(*) AS c FROM merchants WHERE user_id = ?`
    ).get(userId).c;
    const categories = db.prepare(
      `SELECT id, name, icon FROM categories WHERE user_id = ? ORDER BY sort_order, name`
    ).all(userId);
    reply.type('text/html').send(render('merchants', viewCtx(req, {
      title: 'Merchants', rows, total, totals, categories, q, cat,
    })));
  });

  // Re-clean all transactions for this user. The filter strips
  // prefixes/identifiers/multipliers from raw descriptions and
  // consolidates the merchants table, so the list on this page
  // stops growing every time a new share lot or IBAN comes in.
  // Idempotent — safe to run repeatedly.
  app.post('/merchants/reclean', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const t = tFor(req);
    const dryRun = b.dry_run === '1';
    const stats = recleanForUser(db, userId, { dryRun });
    setFlash(reply, t(dryRun ? 'merchants.reclean.preview_flash' : 'merchants.reclean.done_flash', {
      updated:    stats.updated,
      renamed:    stats.renamed,
      merged:     stats.merged,
      recategorized: stats.recategorized,
    }));
    reply.redirect('/merchants');
  });

  app.post('/merchants/:id', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const id = parseInt(req.params.id, 10);
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const catId = b.category_id === '' ? null : parseInt(b.category_id, 10);
    // Verify the merchant belongs to this user, and (if a category is
    // set) that the category does too. Both checks prevent a malicious
    // payload from re-pointing a row at another user's category.
    const own = db.prepare(
      `SELECT 1 FROM merchants WHERE id = ? AND user_id = ?`
    ).get(id, userId);
    if (!own) return reply.code(404).send('Not found');
    if (catId !== null) {
      const catOk = db.prepare(
        `SELECT 1 FROM categories WHERE id = ? AND user_id = ?`
      ).get(catId, userId);
      if (!catOk) return reply.code(400).send('Bad category');
    }
    if (catId === null) {
      db.prepare(
        `UPDATE merchants SET category_id = NULL, updated_at = datetime("now") WHERE id = ? AND user_id = ?`
      ).run(id, userId);
    } else {
      db.prepare(
        `UPDATE merchants SET category_id = ?, updated_at = datetime("now") WHERE id = ? AND user_id = ?`
      ).run(catId, id, userId);
    }
    reply.redirect(req.headers.referer || '/merchants');
  });
}
