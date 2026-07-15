// app/routes/auth.js
// Login, registration, and logout.
//
// Username rules: 3–32 chars, letters/digits/_/-/. only, must be unique.
// Password rules: ≥ 8 chars, must match the confirmation field. We do
// not enforce complexity (no special-char / digit / mixed-case rules)
// because the bcrypt cost is the real defence; long passphrases are
// fine and often stronger.

import {
  hashPassword, verifyPassword, newSessionId, sessionExpiry,
  setSessionCookie, clearSessionCookie,
} from '../../lib/auth.js';
import { bootstrapNewUser } from '../../lib/bootstrap.js';
import { makeT } from '../../lib/i18n.js';

const USERNAME_RE = /^[A-Za-z0-9._-]{3,32}$/;

export async function register(app, ctx) {
  const { db, render, viewCtx, csrfValid, setFlash, resolveLocale } = ctx;

  // ---------- Login ----------

  app.get('/login', async (req, reply) => {
    if (req.user) return reply.redirect('/');
    const t = makeT(resolveLocale({ user: null, cookies: req.cookies || {}, headers: req.headers || {} }));
    reply.type('text/html').send(render('login', viewCtx(req, { title: t('auth.login_title'), error: null })));
  });

  app.post('/login', async (req, reply) => {
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const t = makeT(resolveLocale({ user: null, cookies: req.cookies || {}, headers: req.headers || {} }));
    const u = String(b.username || '').trim();
    const p = String(b.password || '');
    const user = db.prepare('SELECT id, username, password_hash FROM users WHERE username = ?').get(u);
    if (!user || !(await verifyPassword(p, user.password_hash))) {
      return reply.code(401).type('text/html').send(render('login', viewCtx(req, {
        title: t('auth.login_title'),
        error: t('auth.err_wrong_creds'),
      })));
    }
    const sid = newSessionId();
    db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').run(sid, user.id, sessionExpiry());
    setSessionCookie(reply, sid);
    reply.redirect('/');
  });

  // ---------- Registration ----------

  app.get('/register', async (req, reply) => {
    if (req.user) return reply.redirect('/');
    const t = makeT(resolveLocale({ user: null, cookies: req.cookies || {}, headers: req.headers || {} }));
    reply.type('text/html').send(render('register', viewCtx(req, {
      title: t('auth.register_title'),
      error: null, values: { username: '' },
    })));
  });

  app.post('/register', async (req, reply) => {
    const b = req.body || {};
    if (!csrfValid(req, b._csrf)) return reply.code(403).send('Bad CSRF');
    const t = makeT(resolveLocale({ user: null, cookies: req.cookies || {}, headers: req.headers || {} }));

    const username = String(b.username || '').trim();
    const password = String(b.password || '');
    const confirm  = String(b.confirm  || '');
    const values = { username };

    const fail = (err) => reply.code(400).type('text/html').send(render('register', viewCtx(req, {
      title: t('auth.register_title'), error: err, values,
    })));

    if (!USERNAME_RE.test(username)) {
      return fail(t('auth.err_username_format'));
    }
    if (password.length < 8) {
      return fail(t('auth.err_password_short'));
    }
    if (password !== confirm) {
      return fail(t('auth.err_password_mismatch'));
    }
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
      return fail(t('auth.err_username_taken'));
    }

    const hash = await hashPassword(password);
    let userId;
    try {
      const r = db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run(username, hash);
      userId = r.lastInsertRowid;
    } catch (e) {
      // Race condition / unique constraint — surface a friendly error.
      return fail(t('auth.err_username_taken'));
    }

    // Seed a per-user copy of the default categories + sources + rules
    // so the new user gets a working app on first login, not an empty
    // shell. The "My Rules" set points at those defaults.
    bootstrapNewUser(db, userId);

    const sid = newSessionId();
    db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').run(sid, userId, sessionExpiry());
    setSessionCookie(reply, sid);
    // 303 See Other forces the client to follow up with a GET on the
    // next URL (browsers do this anyway, but curl + some clients need
    // it explicit).
    reply.code(303).redirect('/');
  });

  // ---------- Logout ----------

  app.post('/logout', async (req, reply) => {
    const sid = req.cookies[ctx.SESSION_COOKIE];
    if (sid) db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
    clearSessionCookie(reply);
    reply.redirect('/login');
  });
}
