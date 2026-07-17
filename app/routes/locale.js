// app/routes/locale.js
// Language switcher endpoint. Accepts a locale code via POST,
// validates it against the registered locales, persists the choice
// (DB column for logged-in users, cookie for everyone), and
// redirects back to the referer (or /).
//
// Keeping the switch as a POST (not a GET) prevents accidental
// switches via prefetchers, link previews, or browser back/forward
// caching.

import { LOCALES, setLocaleCookie } from '../../lib/i18n.js';

const _supported = new Set(LOCALES.map(l => l.code));

export async function register(app, ctx) {
  const { db, csrfValid, viewCtx, makeT } = ctx;

  app.post('/api/locale', async (req, reply) => {
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');

    const code = String(b.locale || '').trim().toLowerCase();
    if (!_supported.has(code)) {
      return reply.code(400).type('text/html').send('Unsupported locale: ' + code);
    }

    // Persist per-user when logged in. The DB column is the source
    // of truth once a user has an account; the cookie is the
    // fallback for anonymous pages (login/register) and to avoid a
    // round-trip to the DB on every request.
    if (req.user) {
      db.prepare(`UPDATE users SET locale = ? WHERE id = ?`).run(code, req.user.id);
    }
    setLocaleCookie(reply, code);

    // Send the user back where they came from. The referer is set
    // by the browser when the request comes from a form on one of
    // our pages; if it's missing or cross-origin, fall back to /.
    const ref = req.headers.referer || '/';
    let target = '/';
    try {
      const u = new URL(ref);
      // Only redirect to our own origin — never bounce the user
      // to a third-party site via the referer header.
      if (u.origin === req.headers['x-forwarded-host']
          || u.host === (req.headers.host || '')) {
        target = u.pathname + u.search + u.hash;
      }
    } catch (e) { /* malformed referer — use fallback */ }
    reply.redirect(target);
  });
}
