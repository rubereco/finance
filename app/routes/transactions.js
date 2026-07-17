// app/routes/transactions.js
// Transactions list (paginated, filterable) and per-transaction
// edit/categorise/delete endpoints. Every query is scoped by
// `req.user.id` so users can only see/modify their own rows.

import { cleanDescription } from '../../lib/cleanDescription.js';

export async function register(app, ctx) {
  const { db, render, viewCtx, requireAuth, csrfValid, setFlash,
          parseTxFilters, buildTxWhere } = ctx;

  // ---------- List ----------

  app.get('/transactions', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const f = parseTxFilters(req.query || {});
    const page = Math.max(1, parseInt(req.query?.page, 10) || 1);
    const limit = 50;
    const offset = (page - 1) * limit;

    const { sql, params } = buildTxWhere(userId, f);
    const rows = db.prepare(`
      SELECT t.id, date(t.occurred_at) AS date, t.description_raw AS description,
             t.amount_cents, t.category_id, t.subcategory, s.name AS source
      FROM transactions t JOIN sources s ON s.id = t.source_id
      WHERE ${sql}
      ORDER BY t.occurred_at DESC, t.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    const total = db.prepare(
      `SELECT COUNT(*) AS c FROM transactions t WHERE ${sql}`
    ).get(...params).c;

    const categories = db.prepare(
      `SELECT id, name, icon, color FROM categories WHERE user_id = ? ORDER BY sort_order, name`
    ).all(userId);
    const sources = db.prepare(
      `SELECT id, name FROM sources WHERE user_id = ? ORDER BY name`
    ).all(userId);

    // date bounds for the picker (empty string if no data).
    const { dataBounds } = await import('../../lib/analytics.js');
    const bounds = dataBounds(db, userId);
    const minDate = (bounds.minDate || '').slice(0, 10);
    const maxDate = (bounds.maxDate || '').slice(0, 10);

    reply.type('text/html').send(render('transactions', viewCtx(req, {
      title: 'Transactions',
      rows, total, page, categories, sources, minDate, maxDate,
      // Explicit defaults for every variable the template references.
      // (Otherwise the `with(s) {}` block in render.js throws ReferenceError
      //  for undefined identifiers and we end up with [[ERR: ...]] in the HTML.)
      q: f.q || '',
      cat: f.cat || '',
      src: f.src || '',
      flow: f.flow || '',
      uncat: f.uncat ? '1' : '',
      merchant: f.merchant || '',
      date_from: f.date_from || '',
      date_to: f.date_to || '',
      qparams: {
        q: f.q || '',
        cat: f.cat || '',
        src: f.src || '',
        flow: f.flow || '',
        uncat: f.uncat ? '1' : '',
        merchant: f.merchant || '',
        date_from: f.date_from || '',
        date_to: f.date_to || '',
      },
      ...f,
    })));
  });

  // ---------- Single transaction (edit) ----------

  app.get('/transactions/:id', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const id = parseInt(req.params.id, 10);
    const t = db.prepare(`
      SELECT t.*, s.name AS source FROM transactions t
      JOIN sources s ON s.id = t.source_id
      WHERE t.user_id = ? AND t.id = ?
    `).get(userId, id);
    if (!t) return reply.code(404).send('Not found');
    const categories = db.prepare(
      `SELECT id, name, icon FROM categories WHERE user_id = ? ORDER BY sort_order, name`
    ).all(userId);
    reply.type('text/html').send(render('transaction_edit', viewCtx(req, {
      title: 'Edit transaction', tx: t, categories,
    })));
  });

  app.post('/transactions/:id', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const id = parseInt(req.params.id, 10);
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const t = db.prepare(
      `SELECT id, description_raw, source_id, amount_cents
       FROM transactions WHERE user_id = ? AND id = ?`
    ).get(userId, id);
    if (!t) return reply.code(404).send('Not found');

    const newCat = b.category_id === '' ? null : parseInt(b.category_id, 10);
    const subcat = b.subcategory ? String(b.subcategory).slice(0, 100) : null;
    const note = b.note ? String(b.note).slice(0, 1000) : null;
    const descRaw = String(b.description_raw || t.description_raw).slice(0, 500);
    const sourceName = db.prepare(
      `SELECT s.name FROM transactions t JOIN sources s ON s.id = t.source_id WHERE t.id = ? AND t.user_id = ?`
    ).get(id, userId)?.name || 'Manual';
    const occurredAt = String(b.occurred_at || new Date().toISOString());
    const amountCents = parseInt(b.amount_cents, 10);
    const currency = String(b.currency || 'EUR').slice(0, 3);
    const kind = b.kind ? String(b.kind).slice(0, 50) : null;
    const flow = amountCents >= 0 ? 'in' : 'out';

    if (!Number.isFinite(amountCents)) return reply.code(400).send('Bad amount');

    const descClean = cleanDescription(descRaw, { sourceName });
    db.prepare(`
      UPDATE transactions SET
        occurred_at = ?, amount_cents = ?, currency = ?, flow = ?, kind = ?,
        description_raw = ?, description_clean = ?, category_id = ?, subcategory = ?,
        note = ?, updated_at = datetime('now')
      WHERE user_id = ? AND id = ?
    `).run(
      occurredAt, amountCents, currency, flow, kind,
      descRaw, descClean,
      Number.isFinite(newCat) ? newCat : null, subcat, note,
      userId, id,
    );

    // If "learn" was checked, also save/update the merchant for this user.
    if (b.learn === '1' && newCat) {
      db.prepare(`
        INSERT INTO merchants (user_id, name, category_id, subcategory)
        VALUES (?, ?, ?, ?)
        ON CONFLICT (user_id, name) DO UPDATE SET
          category_id = excluded.category_id,
          subcategory = excluded.subcategory,
          updated_at = datetime('now')
      `).run(userId, descClean, newCat, subcat);
    }

    reply.redirect('/transactions');
  });

  app.post('/transactions/:id/categorize', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const id = parseInt(req.params.id, 10);
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const newCat = b.category_id === '' ? null : parseInt(b.category_id, 10);
    if (!Number.isFinite(newCat)) return reply.code(400).send('Bad category');
    // Scope the update by user_id so a request can't tweak another user's txn.
    const r = db.prepare(
      `UPDATE transactions SET category_id = ?, updated_at = datetime('now') WHERE user_id = ? AND id = ?`
    ).run(newCat, userId, id);
    if (r.changes === 0) return reply.code(404).send('Not found');
    if ((req.headers.accept || '').includes('application/json')) return { ok: true };
    return reply.redirect(req.headers.referer || '/transactions');
  });

  app.post('/transactions/:id/delete', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const id = parseInt(req.params.id, 10);
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const r = db.prepare(
      `DELETE FROM transactions WHERE user_id = ? AND id = ?`
    ).run(userId, id);
    if (r.changes === 0) return reply.code(404).send('Not found');
    reply.redirect('/transactions');
  });
}
