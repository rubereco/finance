// app/routes/import.js
// CSV import: parses Trade Republic or Imagin exports, de-dupes by
// external_id, applies the active rule set to categorise each row,
// and (when not dry-run) writes new transactions + learns merchant
// mappings. Sources are auto-created on the fly if the user hasn't
// set them up yet — there's no "configure sources first" gate.

import * as tr from '../../lib/parsers/tradeRepublic.js';
import * as imagin from '../../lib/parsers/imagin.js';
import * as imaginCards from '../../lib/parsers/imaginCards.js';
import { applyRulesToTransaction } from '../../lib/categorize.js';
import { cleanDescription } from '../../lib/cleanDescription.js';
import { toMinor } from '../../lib/money.js';

export async function register(app, ctx) {
  const { db, render, viewCtx, requireAuth, csrfValid, setFlash, makeT, resolveLocale } = ctx;
  function tFor(req) {
    return makeT(resolveLocale({
      user: req.user, cookies: req.cookies || {}, headers: req.headers || {},
    }));
  }

  // ---------- Pages ----------

  // The ingestion tab: manual entry + CSV upload + recent imports.
  // (Renamed from /import; old path redirects here so existing
  // bookmarks and links keep working.)
  app.get('/ingestion', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const lastImports = db.prepare(`
      SELECT * FROM import_log WHERE user_id = ? ORDER BY id DESC LIMIT 5
    `).all(userId);
    const categories = db.prepare(
      `SELECT id, name, icon, color FROM categories WHERE user_id = ? ORDER BY sort_order, name`
    ).all(userId);
    const sources = db.prepare(
      `SELECT id, name FROM sources WHERE user_id = ? ORDER BY name`
    ).all(userId);
    // Default the date input to today (in the user's local timezone —
    // the form input is type=date which renders as YYYY-MM-DD).
    const today = new Date().toISOString().slice(0, 10);
    reply.type('text/html').send(render('ingestion', viewCtx(req, {
      title: 'Ingestion', lastImports, categories, sources,
      today,
      // Pre-fill the form on error so the user doesn't lose their
      // input. Route re-renders the page on bad input rather than
      // 400-ing, mirroring the CSV upload form's behaviour.
      form: req.query?.replay || null,
    })));
  });

  // Backwards-compat redirect: /import used to be the tab name.
  app.get('/import', { preHandler: requireAuth }, async (req, reply) => {
    reply.redirect('/ingestion');
  });

  // ---------- Manual entry ----------

  // Create a single transaction from form input. The "Manual" source
  // is auto-created on first use so the user never has to set
  // anything up. If the user picked a category, run the rule engine
  // anyway to pick up any merchant match (a user-chosen category is
  // sticky, but merchant match fires on a different path and can
  // apply to manual entries too).
  app.post('/ingestion/manual', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const t = tFor(req);

    // Date defaults to today if empty / unparseable.
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.occurred_at || ''))
      ? String(b.occurred_at)
      : new Date().toISOString().slice(0, 10);
    const occurredAt = `${date}T12:00:00.000Z`;

    // Amount is signed euros with optional decimals. Negative for
    // expenses. The internal representation is integer cents.
    // toMinor (not Math.round(* 100)) — half-cent rounding survives IEEE 754.
    const amountStr = String(b.amount || '').trim();
    const amountEur = Number(amountStr.replace(',', '.'));
    if (!Number.isFinite(amountEur) || amountEur === 0) {
      return reply.code(400).send(t('ingestion.flash.err_bad_amount'));
    }
    const amountCents = toMinor(amountEur);
    const flow = amountCents >= 0 ? 'in' : 'out';
    const currency = String(b.currency || 'EUR').slice(0, 3).toUpperCase() || 'EUR';

    const description = String(b.description || '').trim().slice(0, 500);
    if (!description) return reply.code(400).send(t('ingestion.flash.err_no_description'));

    const subcategory = b.subcategory ? String(b.subcategory).slice(0, 100) : null;
    const account     = b.account     ? String(b.account).slice(0, 100)     : null;
    const note        = b.note        ? String(b.note).slice(0, 1000)        : null;
    const kind        = b.kind        ? String(b.kind).slice(0, 50)         : null;
    const externalId  = b.external_id ? String(b.external_id).slice(0, 200) : null;

    // Resolve source. Honour the user's choice; if it's "auto" or
    // unknown, fall back to (or create) a "Manual" source.
    const requestedSrc = String(b.source || '').trim();
    let sourceId;
    if (requestedSrc) {
      const src = db.prepare(
        `SELECT id FROM sources WHERE user_id = ? AND name = ?`
      ).get(userId, requestedSrc);
      sourceId = src ? src.id : null;
    }
    if (!sourceId) {
      let manual = db.prepare(
        `SELECT id FROM sources WHERE user_id = ? AND name = 'Manual'`
      ).get(userId);
      if (!manual) {
        const r = db.prepare(
          `INSERT INTO sources (user_id, name, type, parser, starting_balance_cents) VALUES (?, 'Manual', 'manual', NULL, 0)`
        ).run(userId);
        manual = { id: r.lastInsertRowid };
      }
      sourceId = manual.id;
    }

    // Resolve category. The user might have picked one (sticky) or
    // left it blank (let the rule engine decide on re-apply).
    let categoryId = b.category_id === '' || b.category_id == null
      ? null
      : parseInt(b.category_id, 10);
    if (categoryId != null) {
      const owns = db.prepare(
        `SELECT 1 FROM categories WHERE id = ? AND user_id = ?`
      ).get(categoryId, userId);
      if (!owns) categoryId = null;
    }

    const descClean = cleanDescription(description, { sourceName: 'Manual' });
    const result = db.prepare(`
      INSERT INTO transactions
        (user_id, source_id, external_id, occurred_at, amount_cents, currency, flow, kind,
         description_raw, description_clean, category_id, subcategory, account, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      userId, sourceId, externalId, occurredAt, amountCents, currency, flow, kind,
      description, descClean, categoryId, subcategory, account, note,
    );

    // Auto-learn merchant: a manual entry with a user-picked
    // category teaches the merchant table so future imports of the
    // same description get the same category.
    if (categoryId && descClean) {
      db.prepare(`
        INSERT INTO merchants (user_id, name, category_id, subcategory)
        VALUES (?, ?, ?, ?)
        ON CONFLICT (user_id, name) DO UPDATE SET
          category_id = excluded.category_id,
          subcategory = excluded.subcategory,
          updated_at = datetime('now')
      `).run(userId, descClean, categoryId, subcategory);
    }

    setFlash(reply, t('ingestion.flash.added', {
      id: result.lastInsertRowid,
      description: description.slice(0, 60),
      signed_amount: (amountCents >= 0 ? '+' : '') + (amountCents / 100).toFixed(2),
      currency,
    }));
    reply.redirect('/ingestion');
  });

  // ---------- CSV upload (unchanged) ----------

  app.post('/import', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const t = tFor(req);
    if (!req.isMultipart()) return reply.code(400).send('Expected multipart/form-data');
    // Without attachFieldsToBody, drain req.parts() to read both text
    // fields and the file in a single pass.
    let csrfToken = null;
    let sourceHint = '';
    let dryRun = false;
    let fileBuf = null;
    let filename = '';
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        fileBuf = await part.toBuffer();
        filename = part.filename || 'upload.csv';
      } else {
        const v = String(part.value || '');
        if (part.fieldname === '_csrf') csrfToken = v;
        else if (part.fieldname === 'source') sourceHint = v;
        else if (part.fieldname === 'dry_run') dryRun = v === '1';
      }
    }
    if (!csrfValid(req, csrfToken)) return reply.code(403).send('Bad CSRF');
    if (!fileBuf) return reply.code(400).send(t('ingestion.flash.err_no_file'));
    const text = fileBuf.toString('utf8');

    // Detect or honor the explicit source hint.
    // Card movements get a special `isCardEnrich` flag — they share
    // the "Imagin" source with the bank export, but the import flow
    // is different: each card row either enriches a matching
    // "COMPRA AMB TARGETA" row in place, or inserts as a new card
    // transaction. See the insert branch below.
    let parsed, sourceName, isCardEnrich = false;
    if (sourceHint === 'Trade Republic') { parsed = tr.parse(text); sourceName = 'Trade Republic'; }
    else if (sourceHint === 'Imagin Cards') { parsed = imaginCards.parse(text); sourceName = 'Imagin'; isCardEnrich = true; }
    else if (sourceHint === 'Imagin')       { parsed = imagin.parse(text);      sourceName = 'Imagin'; }
    else if (imaginCards.detect(text))      { parsed = imaginCards.parse(text); sourceName = 'Imagin'; isCardEnrich = true; }
    else if (tr.detect(text))               { parsed = tr.parse(text);          sourceName = 'Trade Republic'; }
    else if (imagin.detect(text))           { parsed = imagin.parse(text);      sourceName = 'Imagin'; }
    else return reply.code(400).send(t('ingestion.flash.err_bad_format'));

    // Look up the source for THIS user. If it doesn't exist yet,
    // create it on the fly — at this point we know it's one of our
    // two known parsers (TR or Imagin), so we can fill in the right
    // `type` and `parser` columns. The user gets a fully-functional
    // source row without having to set anything up first.
    let srcRow = db.prepare(
      `SELECT id FROM sources WHERE user_id = ? AND name = ?`
    ).get(userId, sourceName);
    if (!srcRow) {
      const type   = sourceName === 'Trade Republic' ? 'broker' : (sourceName === 'Imagin' ? 'bank' : 'manual');
      const parser = sourceName === 'Trade Republic' ? 'tradeRepublic' : (sourceName === 'Imagin' ? 'imagin' : null);
      const r = db.prepare(
        `INSERT INTO sources (user_id, name, type, parser, starting_balance_cents) VALUES (?, ?, ?, ?, 0)`
      ).run(userId, sourceName, type, parser);
      srcRow = { id: r.lastInsertRowid };
    }
    const sourceId = srcRow.id;

    const existing = new Set(db.prepare(
      `SELECT external_id FROM transactions WHERE user_id = ? AND source_id = ? AND external_id IS NOT NULL`
    ).all(userId, sourceId).map(r => r.external_id));

    let inserted = 0, skipped = 0, uncategorized = 0, enriched = 0;
    if (!dryRun) {
      const stmt = db.prepare(`
        INSERT OR IGNORE INTO transactions
          (user_id, source_id, external_id, occurred_at, amount_cents, currency, flow, kind,
           description_raw, description_clean, category_id, subcategory, merchant_id, account)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const findGeneric = db.prepare(`
        SELECT id, category_id, subcategory, merchant_id
        FROM transactions
        WHERE user_id = ? AND source_id = ?
          AND description_clean = 'COMPRA AMB TARGETA'
          AND date(occurred_at) = date(?)
          AND amount_cents = ?
        LIMIT 1
      `);
      const updateInPlace = db.prepare(`
        UPDATE transactions SET
          description_raw = ?, description_clean = ?,
          kind = ?, account = ?,
          category_id = ?, subcategory = ?, merchant_id = ?,
          updated_at = datetime('now')
        WHERE id = ?
      `);
      const tx = db.transaction(() => {
        for (const t of parsed) {
          if (t.external_id && existing.has(t.external_id)) { skipped++; continue; }
          const flow = t.amount_cents >= 0 ? 'in' : 'out';
          // For card enrichments, the description "source name" is
          // the card export ("Imagin Cards"), not the bank source
          // ("Imagin"), so the INTEREST rewrite and any future
          // source-specific rules fire correctly.
          const sourceLabel = isCardEnrich ? 'Imagin Cards' : sourceName;
          const descClean = cleanDescription(t.description, { sourceName: sourceLabel });

          if (isCardEnrich) {
            // 1. Try to enrich an existing COMPRA AMB TARGETA row in
            //    place. Matching on (date, amount_cents) is exact
            //    enough — Imagin only rounds to whole cents, and two
            //    different card purchases on the same day for the
            //    same cent amount are vanishingly rare.
            const match = findGeneric.get(userId, sourceId, t.occurred_at, t.amount_cents);
            if (match) {
              // Re-run the rule engine with the new description so
              // the merchant table lookup can fire (e.g. SHELL
              // MATARO → Gas stations). Preserve any per-row
              // category the user set manually — they may have
              // overridden the merchant default.
              const cat = applyRulesToTransaction(db, userId, {
                description: t.description, description_clean: descClean, kind: t.kind,
              });
              const accountLabel = t.card ? `Imagin Cards ${t.card}` : 'Imagin Cards';
              updateInPlace.run(
                t.description, descClean, t.kind, accountLabel,
                match.category_id || cat.category_id,
                match.subcategory || cat.subcategory,
                match.merchant_id || cat.merchant_id,
                match.id,
              );
              enriched++;
              continue;
            }
            // 2. No COMPRA AMB TARGETA match — fall through to the
            //    normal INSERT path. The fallback unique index
            //    (user_id, source_id, occurred_at, amount_cents,
            //    description_clean) WHERE external_id IS NULL makes
            //    re-imports a no-op.
            const cat = applyRulesToTransaction(db, userId, {
              description: t.description, description_clean: descClean, kind: t.kind,
            });
            if (!cat.category_id) uncategorized++;
            const accountLabel = t.card ? `Imagin Cards ${t.card}` : 'Imagin Cards';
            const r = stmt.run(
              userId, sourceId, null, t.occurred_at, t.amount_cents, t.currency, flow, t.kind,
              t.description, descClean, cat.category_id, cat.subcategory, cat.merchant_id, accountLabel,
            );
            if (r.changes > 0) inserted++; else skipped++;
          } else {
            const cat = applyRulesToTransaction(db, userId, {
              description: t.description, description_clean: descClean, kind: t.kind,
            });
            if (!cat.category_id) uncategorized++;
            const r = stmt.run(
              userId, sourceId, t.external_id, t.occurred_at, t.amount_cents, t.currency, flow, t.kind,
              t.description, descClean, cat.category_id, cat.subcategory, cat.merchant_id, sourceName,
            );
            if (r.changes > 0) inserted++;
          }
        }
      });
      tx();
      db.prepare(
        `INSERT INTO import_log (user_id, source, inserted, skipped, uncategorized, dry_run) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(userId, isCardEnrich ? 'Imagin Cards' : sourceName, inserted + enriched, skipped, uncategorized, dryRun ? 1 : 0);
    } else {
      for (const t of parsed) {
        if (t.external_id && existing.has(t.external_id)) { skipped++; continue; }
        if (isCardEnrich) {
          const match = db.prepare(`
            SELECT 1 FROM transactions
            WHERE user_id = ? AND source_id = ?
              AND description_clean = 'COMPRA AMB TARGETA'
              AND date(occurred_at) = date(?) AND amount_cents = ?
            LIMIT 1
          `).get(userId, sourceId, t.occurred_at, t.amount_cents);
          if (match) enriched++;
          else inserted++;
        } else {
          const cat = applyRulesToTransaction(db, userId, { description: t.description, kind: t.kind });
          inserted++;
          if (!cat.category_id) uncategorized++;
        }
      }
    }

    // Auto-learn merchants: create merchant rows for transactions
    // that got categorized by a rule, so the user can later override
    // per-merchant in the Merchants page.
    if (!dryRun) {
      const learnStmt = db.prepare(`
        INSERT OR IGNORE INTO merchants (user_id, name, category_id, subcategory)
        SELECT t.user_id, t.description_clean, t.category_id, t.subcategory
        FROM transactions t
        WHERE t.user_id = ? AND t.source_id = ? AND t.category_id IS NOT NULL
          AND t.description_clean != ''
          AND t.description_clean NOT IN (SELECT name FROM merchants WHERE user_id = ?)
      `);
      learnStmt.run(userId, sourceId, userId);
    }

    setFlash(reply, t(isCardEnrich ? 'ingestion.flash.imported_cards' : 'ingestion.flash.imported', {
      dry: dryRun ? '[DRY] ' : '',
      inserted, skipped, uncategorized, enriched,
    }));
    reply.redirect('/ingestion');
  });
}
