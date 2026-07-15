// lib/auth.js
// bcrypt + opaque session tokens in httpOnly cookies.

import bcrypt from 'bcrypt';
import crypto from 'node:crypto';

const BCRYPT_COST = 12;
const SESSION_TTL_DAYS = 30;

export async function hashPassword(plain) {
  return bcrypt.hash(plain, BCRYPT_COST);
}

export async function verifyPassword(plain, hash) {
  if (!hash) return false;
  return bcrypt.compare(plain, hash);
}

export function newSessionId() {
  return crypto.randomBytes(32).toString('base64url');
}

export function sessionExpiry() {
  return new Date(Date.now() + SESSION_TTL_DAYS * 86400_000).toISOString();
}

export const SESSION_COOKIE = 'fin_sid';

export function setSessionCookie(reply, sessionId) {
  reply.setCookie(SESSION_COOKIE, sessionId, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: false,                  // we're behind localhost; turn on with HTTPS
    maxAge: SESSION_TTL_DAYS * 86400,
  });
}

export function clearSessionCookie(reply) {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}
