// app/context.js
// Helpers shared across route modules. Each route receives a `ctx`
// object built by `buildCtx({ db, ... })` in server.js, containing
// per-request utilities (viewCtx) and stateless helpers (csrfValid,
// requireAuth, fmtEur, parseTxFilters, buildTxWhere). Keeping these
// here avoids circular imports between route files and lets each
// route module declare exactly what it depends on.

import { formatMoney, formatCompact } from '../lib/money.js';
import { SESSION_COOKIE } from '../lib/auth.js';
import { csrfValid, getOrIssueCsrf } from '../lib/csrf.js';
import { render } from './render.js';
import { makeT, resolveLocale, clientBundle, LOCALES } from '../lib/i18n.js';

// ---------- user / session ----------

/** Look up the current user from the session cookie, or null. */
export function currentUser(req, db) {
  const sid = req.cookies[SESSION_COOKIE];
  if (!sid) return null;
  const row = db.prepare(`
    SELECT u.id, u.username, u.locale FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND s.expires_at > datetime('now')
  `).get(sid);
  if (row) {
    db.prepare(`UPDATE sessions SET last_seen_at = datetime('now') WHERE id = ?`).run(sid);
  }
  return row || null;
}

/** Fastify preHandler: 302 to /login when the user isn't authed. */
export function requireAuth(req, reply, done) {
  if (!req.user) return reply.code(302).redirect('/login');
  done();
}

// ---------- money / formatters ----------

/** Format a cents-amount as a localised currency string. */
export function fmtEur(cents) { return formatMoney(cents, 'EUR'); }

// ---------- transactions list query helpers ----------

/** Parse the transactions filter query string into a typed object. */
export function parseTxFilters(qs) {
  const f = {};
  if (qs.q) f.q = String(qs.q).slice(0, 200);
  if (qs.cat) f.cat = parseInt(qs.cat, 10);
  if (qs.src) f.src = parseInt(qs.src, 10);
  if (qs.flow === 'in' || qs.flow === 'out') f.flow = qs.flow;
  if (qs.uncat === '1') f.uncat = true;
  if (qs.merchant) f.merchant = String(qs.merchant).slice(0, 100);
  if (qs.date_from && /^\d{4}-\d{2}-\d{2}$/.test(qs.date_from)) f.date_from = qs.date_from;
  if (qs.date_to   && /^\d{4}-\d{2}-\d{2}$/.test(qs.date_to))   f.date_to   = qs.date_to;
  return f;
}

/** Build the SQL WHERE clause + params for a transactions list query.
 *  userId is the FIRST param and is always pinned so users can only
 *  see their own rows. Filter params follow. */
export function buildTxWhere(userId, f) {
  const w = ['t.user_id = ?'];
  const p = [userId];
  if (f.q) { w.push('(t.description_clean LIKE ? OR t.description_raw LIKE ?)'); p.push('%' + f.q.toUpperCase() + '%', '%' + f.q + '%'); }
  if (f.cat) { w.push('t.category_id = ?'); p.push(f.cat); }
  if (f.src) { w.push('t.source_id = ?'); p.push(f.src); }
  if (f.flow) { w.push('t.flow = ?'); p.push(f.flow); }
  if (f.uncat) w.push('t.category_id IS NULL');
  if (f.merchant) {
    // match either by the merchant table (if linked) or by the raw description
    w.push('(EXISTS (SELECT 1 FROM merchants m WHERE m.id = t.merchant_id AND m.name = ?) OR t.description_clean = ?)');
    p.push(f.merchant.toUpperCase().trim(), f.merchant.toUpperCase().trim());
  }
  if (f.date_from) { w.push('date(t.occurred_at) >= date(?)'); p.push(f.date_from); }
  if (f.date_to)   { w.push('date(t.occurred_at) <= date(?)'); p.push(f.date_to); }
  return { sql: w.join(' AND '), params: p };
}

// ---------- flash messages (one-shot, session-scoped) ----------
//
// Handlers call `setFlash(reply, msg)` before redirecting; the next
// render (after the 303 round-trip) reads from `getFlash(req)` and
// shows it exactly once. Stored in memory keyed by session id, with
// a 30-second expiry, so they're safe across restarts inside the
// same user session but don't leak across users.

const _flashStore = new Map();
// setFlash(reply, msg, kind?) — kind is one of 'success' | 'error' |
// 'warning' | undefined. Undefined renders as a neutral (info) flash.
export function setFlash(reply, msg, kind) {
  if (!msg) return;
  const sid = (reply.request && reply.request.cookies && reply.request.cookies[SESSION_COOKIE]) || '__anon__';
  _flashStore.set(sid, {
    msg: String(msg).slice(0, 500),
    kind: ['success', 'error', 'warning'].includes(kind) ? kind : null,
    expires: Date.now() + 30_000,
  });
}
export function getFlash(req) {
  const sid = req.cookies[SESSION_COOKIE] || '__anon__';
  const f = _flashStore.get(sid);
  if (!f) return null;
  _flashStore.delete(sid);
  if (f.expires < Date.now()) return null;
  return f;
}
// Sweep expired entries every minute to bound memory.
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of _flashStore) {
    if (v.expires < now) _flashStore.delete(k);
  }
}, 60_000).unref();

// ---------- view context ----------

/** Always signed. `+€1,240.50`, `-€812.30`, or `€0.00` for zero.
 *  Use for *actions* (income, expenses, individual transactions):
 *  the +/- sign makes the direction of money movement explicit. */
function fmtSigned(cents) { return formatMoney(cents, 'EUR', { signed: true }); }

/** Signed only when negative. `€428.20` (positive) or `-€248.31` (negative).
 *  Use for *stats* (net, wealth, liquid, balance, savings rate): the
 *  +/- sign for positive stats is redundant with the green colour
 *  and creates visual noise. The minus stays for negative stats so
 *  the direction is still legible without relying on colour alone. */
function fmtStat(cents) {
  if (cents == null) return '€0.00';
  if (cents < 0) return '-' + formatMoney(-cents, 'EUR');
  return formatMoney(cents, 'EUR');
}

/** Compact form for narrow UI (mobile KPI tiles). Below €1,000
 *  falls through to fmtStat; above that, switches to k/M suffix.
 *  Matches fmtStat's sign convention: no leading + on positives,
 *  - on negatives. */
function fmtCompact(cents) { return formatCompact(cents, 'EUR'); }

/** Classify a money value for color-coding. Returns 'pos' | 'neg' | ''. */
function moneyClass(cents) {
  if (cents > 0) return 'pos';
  if (cents < 0) return 'neg';
  return '';
}

/** Build the per-request view context every template gets.
 *  Locale is resolved once per request (DB user > cookie > Accept-
 *  Language > 'en') and bound to t() so the lookup is O(1). The
 *  resolved locale is also exposed as a string for templates that
 *  need to set <html lang="..."> and for the language switcher. */
export function viewCtx(req, extra = {}) {
  const user = req.user || null;
  const csrf = req.csrf || '';
  // Resolve the locale here so every template gets a t() and locale
  // consistent with the actual <html lang> we'll write.
  const locale = resolveLocale({
    user,
    cookies: req.cookies || {},
    headers: req.headers || {},
  });
  const t = makeT(locale);
  // Render the nav with t() in scope. Passing t() lets nav links,
  // logout button, and the language switcher translate.
  const nav_html = user ? render('_nav', { user, csrf, t, locale, locales: LOCALES }) : '';
  const _flash = getFlash(req);
  const sessionFlash = _flash ? _flash.msg : null;
  const sessionFlashKind = _flash ? _flash.kind : null;
  // Initial theme for the page. ?theme=light or ?theme=dark in the
  // URL forces a theme override for the duration of this request.
  // The bootstrap script then takes over on the client, falling
  // back to localStorage / prefers-color-scheme. The override is
  // intended for previews and screenshot tests; the user can still
  // click the toggle to switch.
  let initialTheme = null;
  const themeQ = req.query && req.query.theme;
  if (themeQ === 'light' || themeQ === 'dark') initialTheme = themeQ;
  // Client-side translation bundle: a flat key→string object that
  // chart tooltips, confirm() dialogs, and live JS can use without
  // re-fetching the locale file. Exposed as a <script> in _layout.
  const i18nClient = clientBundle(locale);
  return {
    user,
    csrf,
    nav_html,
    sessionFlash,
    sessionFlashKind,
    initialTheme,
    locale,
    locales: LOCALES,
    t,
    i18nClient,
    fmtEur,
    fmtSigned,
    fmtStat,
    fmtCompact,
    moneyClass,
    qs: (obj) => new URLSearchParams(obj).toString(),
    ...extra,
  };
}

/** Build the ctx object passed to every route module on register. */
export function buildCtx(db) {
  return {
    db,
    render,
    csrfValid,
    getOrIssueCsrf,
    setFlash,
    fmtEur,
    fmtSigned,
    fmtStat,
    fmtCompact,
    moneyClass,
    viewCtx,
    requireAuth,
    parseTxFilters,
    buildTxWhere,
    makeT,        // for routes that need a t() outside viewCtx
    resolveLocale, // ditto
    LOCALES,
    SESSION_COOKIE,
  };
}
