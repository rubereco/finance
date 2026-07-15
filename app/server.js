// app/server.js
// Bootstrap: open the DB, run pending migrations, build the Fastify
// app, register plugins, install the per-request hook that resolves
// the user + CSRF token, then mount each route module from
// app/routes/.
//
// All HTTP handlers live in app/routes/* — this file should stay
// short and read top-to-bottom as a wiring diagram.

import Fastify from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyFormbody from '@fastify/formbody';
import fastifyMultipart from '@fastify/multipart';
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { runMigrations } from '../lib/migrate.js';
import { getOrIssueCsrf } from '../lib/csrf.js';
import { currentUser, requireAuth, buildCtx } from './context.js';

import * as routes from './routes/index.js';

// ---------- Paths ----------

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DB_PATH = process.env.DB_PATH || join(ROOT, 'data', 'finance.db');
const PORT = process.env.PORT || '127.0.0.1:4173';
const [HOST, portStr] = PORT.split(':');
const PORT_NUM = parseInt(portStr, 10);

// ---------- Database ----------

mkdirSync(dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('foreign_keys = ON');
db.pragma('journal_mode = WAL');

// Run any pending schema migrations before anything else queries the
// DB. This makes the server self-heal on `docker compose restart`
// when the on-disk DB is on an older schema than the code expects.
// Idempotent: no-op on a current DB.
await runMigrations(db, process.env.OWNER_USERNAME || 'ruben');

// `import_log` is added by this server (not the schema.sql bootstrap
// because the multi-user migration touched the users table but didn't
// add import_log). Idempotent.
db.exec(`
  CREATE TABLE IF NOT EXISTS import_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL DEFAULT 1,
    at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    source TEXT NOT NULL,
    inserted INTEGER NOT NULL DEFAULT 0,
    skipped INTEGER NOT NULL DEFAULT 0,
    uncategorized INTEGER NOT NULL DEFAULT 0,
    dry_run INTEGER NOT NULL DEFAULT 0
  );
`);

// ---------- App ----------

const app = Fastify({ logger: { level: 'info' } });
await app.register(fastifyCookie, { secret: process.env.COOKIE_SECRET || 'dev-cookie-secret-change-me' });
await app.register(fastifyFormbody);
await app.register(fastifyMultipart, {
  limits: { fileSize: 20 * 1024 * 1024 }, // 20MB CSV cap
});

// Per-request: resolve user from session cookie + mint/refresh CSRF
// token. `req.user` and `req.csrf` are read by every route's viewCtx
// and CSRF check.
app.addHook('preHandler', async (req, reply) => {
  req.csrf = getOrIssueCsrf(req, reply);
  req.user = currentUser(req, db);
});

// ---------- Routes ----------

const ctx = buildCtx(db);
ctx.ROOT = ROOT;          // static route needs to know where the CSS lives
ctx.requireAuth = requireAuth;  // Fastify preHandler expects this exact signature

// Mount in URL-prefix order — auth and static first so they short-
// circuit before any auth-gated handler runs. Each register() call
// is async-safe (Fastify queues them) but the modules themselves are
// sync, so we can just await each.
await routes.static(app, ctx);
await routes.auth(app, ctx);
await routes.dashboard(app, ctx);
await routes.reports(app, ctx);
await routes.transactions(app, ctx);
await routes.rules(app, ctx);
await routes.rule_sets(app, ctx);
await routes.merchants(app, ctx);
await routes.import(app, ctx);
await routes.locale(app, ctx);

// ---------- Start ----------

app.listen({ host: HOST, port: PORT_NUM }).then((addr) => {
  app.log.info(`Finance app listening on http://${addr}`);
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
