// lib/csrf.js
// Double-submit cookie + form field. For an SPA-less server-rendered app.

import crypto from 'node:crypto';

export const CSRF_COOKIE = 'fin_csrf';
export const CSRF_FIELD  = '_csrf';

export function issueCsrf(reply) {
  const token = crypto.randomBytes(24).toString('base64url');
  reply.setCookie(CSRF_COOKIE, token, {
    path: '/',
    httpOnly: false,                 // form needs to read it for the hidden field
    sameSite: 'lax',
    secure: false,
    maxAge: 12 * 3600,
  });
  return token;
}

export function getOrIssueCsrf(req, reply) {
  const cur = req.cookies[CSRF_COOKIE];
  if (cur) return cur;
  return issueCsrf(reply);
}

/** Constant-time compare. */
export function csrfValid(req, bodyToken) {
  const cookieToken = req.cookies[CSRF_COOKIE];
  if (!cookieToken || !bodyToken) return false;
  const a = Buffer.from(cookieToken);
  const b = Buffer.from(bodyToken);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
