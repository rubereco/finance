// app/routes/static.js
// Health check + the single hand-rolled CSS file. We don't use
// fastify-static because we only serve one tiny CSS file and
// there's no need to spin up another plugin for it.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export async function register(app, ctx) {
  const ROOT = ctx.ROOT;

  app.get('/healthz', async () => ({ ok: true, ts: new Date().toISOString() }));

  app.get('/app.css', async (req, reply) => {
    reply.type('text/css').send(readFileSync(join(ROOT, 'public', 'app.css'), 'utf8'));
  });

  // Theme preview: a self-contained page showing the dark and light
  // palettes side-by-side. Useful for visual inspection and as a
  // sandbox for tweaking the design tokens.
  app.get('/preview.html', async (req, reply) => {
    reply.type('text/html').send(readFileSync(join(ROOT, 'public', 'preview.html'), 'utf8'));
  });
}
