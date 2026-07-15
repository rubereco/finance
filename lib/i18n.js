// lib/i18n.js
// Server-side translations for the finance app.
//
// Resolution order (highest priority first):
//   1. `users.locale` column (loaded once per request from the DB)
//   2. `locale` cookie (set by /api/locale, survives logouts)
//   3. `Accept-Language` request header (browser preference)
//   4. `en` (the only fully-translated locale we ship; 'en' is the
//      canonical source of truth and a safe fallback)
//
// Lookup:
//   t('common.save')                              → "Save"
//   t('dashboard.kpi.income')                     → "Income"
//   t('transactions.count_matching', { n: 23 })   → "23 transactions matching."
//   t('foo.bar', { name: 'World' })               → "Hello, World!"  (when the
//                                                     string is "Hello, {{name}}!")
//
// Missing-key behaviour:
//   - Key exists in current locale, missing vars → returns the
//     partially-substituted string (so a missing count still renders).
//   - Key missing in current locale, present in en → returns the en
//     value (English fallback).
//   - Key missing in both → returns `[[t:foo.bar]]` so it's obvious
//     in QA without crashing the page.
//
// Pluralization: light-touch. Most plural strings in finance
// ("1 transaction" / "23 transactions") are handled by the template
// (`{{n}} transaction{{n === 1 ? '' : 's'}}`) and never reach t(). The
// only place where we use a real plural form is when the singular and
// plural are different words (none today). If we need it later,
// add a `tChoice(key, n, vars)` that uses the `{n, plural, ...}`
// ICU-style shape.

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const LOCALES_DIR = join(__dirname, '..', 'locales');

// ---------- Locale registry ----------

/** Every locale the app can render in. Order = display order in
 *  the language picker. Add a new entry when adding a JSON file. */
export const LOCALES = [
  { code: 'en', label: 'English',  flag: '🇬🇧' },
  { code: 'es', label: 'Español',  flag: '🇪🇸' },
];

/** Map code → display entry for quick lookup. */
const _byCode = new Map(LOCALES.map(l => [l.code, l]));

/** Set of supported codes for fast membership tests. */
const _supported = new Set(LOCALES.map(l => l.code));

/** Files we know exist on disk. Filled lazily by `loadLocale()`. */
const _cache = new Map();   // code → object tree

function loadLocale(code) {
  if (_cache.has(code)) return _cache.get(code);
  const path = join(LOCALES_DIR, `${code}.json`);
  if (!existsSync(path)) {
    _cache.set(code, {});   // empty object → every key falls back to en
    return _cache.get(code);
  }
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'));
    _cache.set(code, data);
  } catch (e) {
    console.error(`[i18n] Failed to load locale "${code}": ${e.message}`);
    _cache.set(code, {});
  }
  return _cache.get(code);
}

/** Look up a dot-separated key inside a locale object. Returns
 *  undefined when any segment is missing. */
function getPath(obj, key) {
  if (!obj || typeof key !== 'string') return undefined;
  const parts = key.split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return typeof cur === 'string' ? cur : undefined;
}

/** Replace `${name}` placeholders in `s` with values from `vars`.
 *  Missing variables stay as `${name}` so the bug is visible.
 *  We use `${...}` (printf-style) rather than `{{...}}` because the
 *  latter is reserved by the project's template engine (app/render.js)
 *  for `{{ expr }}` (escaped) and `{{! expr }}` (unescaped). Using
 *  `${...}` keeps the client bundle (which is JSON-serialized into a
 *  `<script>` block) free of characters the template engine would
 *  try to re-evaluate. */
function substitute(s, vars) {
  if (!vars) return s;
  return s.replace(/\$\{\s*([\w.]+)\s*\}/g, (whole, name) => {
    // Support nested: vars.user.name → "Alice"
    const parts = name.split('.');
    let v = vars;
    for (const p of parts) {
      if (v == null || typeof v !== 'object') { return whole; }
      v = v[p];
    }
    return v == null ? whole : String(v);
  });
}

// ---------- Locale resolution ----------

const COOKIE = 'locale';

/** Extract the best locale from an Accept-Language header.
 *  Returns the first tag that matches a supported locale, or 'en'. */
function pickFromAcceptLanguage(header) {
  if (!header || typeof header !== 'string') return null;
  // Tags are comma-separated, with `;q=0.8` weights. We don't
  // bother with the weight ranking — a simple prefix match is good
  // enough for the two-locale app we are.
  for (const raw of header.split(',')) {
    const tag = raw.split(';')[0].trim().toLowerCase();   // e.g. "es-es", "en"
    if (!tag) continue;
    // Exact match first ("es" → "es")
    if (_supported.has(tag)) return tag;
    // Then language-only prefix match ("es-es" → "es", "en-us" → "en")
    const primary = tag.split('-')[0];
    if (_supported.has(primary)) return primary;
  }
  return null;
}

/** Resolve the locale to use for a request, given the (possibly null)
 *  current user and the request's cookies/headers. */
export function resolveLocale({ user = null, cookies = {}, headers = {} } = {}) {
  if (user && user.locale && _supported.has(user.locale)) return user.locale;
  if (cookies[COOKIE] && _supported.has(cookies[COOKIE])) return cookies[COOKIE];
  const fromHeader = pickFromAcceptLanguage(headers['accept-language']);
  if (fromHeader) return fromHeader;
  return 'en';
}

/** Set the locale cookie on a reply. The cookie is readable by
 *  the server on subsequent requests and survives logout. */
export function setLocaleCookie(reply, code) {
  if (!_supported.has(code)) return;
  // SameSite=Lax is the safe default; Secure would require HTTPS.
  reply.setCookie(COOKIE, code, {
    path: '/',
    maxAge: 60 * 60 * 24 * 365,   // 1 year
    sameSite: 'lax',
    httpOnly: false,              // readable by the bootstrap script too
  });
}

// ---------- Translation function ----------

/** Build a t() function bound to a specific locale. */
export function makeT(localeCode) {
  const code = _supported.has(localeCode) ? localeCode : 'en';
  const tree = loadLocale(code);
  const fallback = loadLocale('en');
  return function t(key, vars) {
    let s = getPath(tree, key);
    if (s == null) {
      s = getPath(fallback, key);
      if (s == null) return `[[t:${key}]]`;
    }
    return substitute(s, vars);
  };
}

// ---------- Exports for the bootstrap script ----------

/** Minimal client-side bundle: a JSON-serializable flat key→string
 *  dict for the active locale (with the English strings merged in
 *  as a fallback for any key missing in the active locale). The
 *  layout wraps this dict in a `t()` function in pure JS so client
 *  scripts can call `window.__i18n.t(<key>, <vars>)` exactly like
 *  the server. Nested objects are flattened with dot-notation keys. */
export function clientBundle(localeCode) {
  const code = _supported.has(localeCode) ? localeCode : 'en';
  const tree = loadLocale(code);
  const en = loadLocale('en');
  const dict = {};
  function walk(obj, prefix) {
    if (obj == null || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (typeof v === 'string') dict[key] = v;
      else if (v && typeof v === 'object') walk(v, key);
    }
  }
  // Walk English FIRST so the active locale (walked second) wins for
  // any key present in both. The active locale is the source of
  // truth; English is the safety net for missing keys.
  walk(en, '');
  walk(tree, '');
  return { locale: code, dict, locales: LOCALES };
}
