// app/render.js
// Tiny template engine. Each template is HTML with {{var}} and {{!raw}} placeholders.
// `render(name, scope)` returns the rendered string.
//
// ESM-only. No build step. Server-rendered.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const VIEW_DIR = join(__dirname, 'views');

const cache = new Map();

function load(name) {
  if (cache.has(name)) return cache.get(name);
  const path = join(VIEW_DIR, name.endsWith('.html') ? name : name + '.html');
  const raw = readFileSync(path, 'utf8');
  // Split out optional layout: lines starting with "{{! extends 'foo.html' }}"
  let layout = null;
  let body = raw;
  const m = raw.match(/^\{\{! extends '([^']+)'\s*\}\}\s*\n/);
  if (m) { layout = m[1]; body = raw.slice(m[0].length); }
  const t = { layout, body, path };
  cache.set(name, t);
  return t;
}

function escape(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function substitute(tpl, scope) {
  return tpl.replace(/\{\{!([\s\S]*?)\}\}/g, (_, code) => {
    // {{! code }} — unescaped, JS evaluation
    try {
      const fn = new Function('s', `with (s) { return (${code}); }`);
      const v = fn(scope);
      return v == null ? '' : String(v);
    } catch (e) {
      return `[[ERR: ${e.message}]]`;
    }
  }).replace(/\{\{([\s\S]+?)\}\}/g, (_, expr) => {
    // {{ expr }} — escaped
    try {
      const fn = new Function('s', `with (s) { return (${expr}); }`);
      const v = fn(scope);
      return escape(v);
    } catch (e) {
      return `[[ERR: ${e.message}]]`;
    }
  });
}

export function render(name, scope = {}) {
  const t = load(name);
  const body = substitute(t.body, scope);
  if (t.layout) {
    // Render any partials requested by the page (e.g. nav_html) BEFORE
    // passing to the layout, so layout templates can reference them.
    for (const key of Object.keys(scope)) {
      if (key.endsWith('_html') && typeof scope[key] === 'string') {
        // already a string — skip
      }
    }
    scope._body = body;
    return substitute(load(t.layout).body, scope);
  }
  return body;
}
