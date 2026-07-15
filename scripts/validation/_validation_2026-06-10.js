// scripts/_validation_2026-06-10.js
//
// Autonomous finance-app validator for 2026-06-10. Targets 3 components:
//   - lib/daterange.js   (regression re-test of periodsBetween maxPeriods cap;
//                         all functions exercised: parseRange, monthsBetween,
//                         yearsBetween, periodsBetween, PRESET_OPTIONS)
//   - lib/rule_sets.js   (regression re-test of deleteRuleSet active-set
//                         fallback; all functions exercised including the
//                         system-merge diff/apply flow)
//   - lib/migrate.js     (regression re-test of migrateUserBackfill
//                         half-state repair; runMigrations and individual
//                         migration idempotency exercised)
//
// Mocked data only. Uses an in-memory SQLite seeded from db/schema.sql
// for write paths. daterange is pure and uses no DB. NEVER touches
// data/finance.db.

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const SCHEMA_SQL = readFileSync(join(ROOT, 'db', 'schema.sql'), 'utf8');

const OWNER_USERNAME = 'valtest_owner';

// runMigrations is async — load it at module top so we can call it
// from freshDb() before any rule_sets tests run.
const _migrations = await import('../lib/migrate.js');

// ── harness ────────────────────────────────────────────────────────────────
const t0 = Date.now();
let pass = 0, fail = 0;
const failures = [];
const t = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); pass++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); fail++; failures.push({ name, message: e.message }); }
};

// Build a fresh in-memory DB. Pre-seeds the owner user (idempotent).
// Runs migrations on it too — schema.sql alone doesn't include
// imported_from_sys_id on rules, which rule_sets.js expects.
async function freshDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA_SQL);
  const r = db.prepare(
    `INSERT INTO users (username, password_hash) VALUES (?, 'x')`
  ).run(OWNER_USERNAME);
  const ownerId = Number(r.lastInsertRowid);
  await _migrations.runMigrations(db, OWNER_USERNAME);
  return { db, ownerId };
}

// ────────────────────────────────────────────────────────────────────────────
// lib/daterange.js
// ────────────────────────────────────────────────────────────────────────────
console.log('=== lib/daterange.js ===');
{
  const dr = await import('../lib/daterange.js');
  const { parseRange, PRESET_OPTIONS, monthsBetween, yearsBetween, periodsBetween } = dr;

  // ── parseRange: presets, custom ranges, fallbacks, dataBounds, i18n ──
  await t('parseRange: this-month preset resolves to current month', async () => {
    const r = parseRange({ preset: 'this-month' });
    const d = new Date();
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    assert.equal(r.from.slice(0, 7), ym, `from=${r.from}`);
    assert.equal(r.to.slice(0, 7), ym, `to=${r.to}`);
    assert.equal(r.preset, 'this-month');
  });

  await t('parseRange: explicit from+to always win over preset', async () => {
    const r = parseRange({ preset: 'this-month', from: '2020-01-15', to: '2020-02-15' });
    assert.equal(r.from, '2020-01-15');
    assert.equal(r.to, '2020-02-15');
    assert.equal(r.custom, true);
    assert.equal(r.preset, '');  // preset cleared when explicit dates supplied
  });

  await t('parseRange: from > to is swapped, not rejected', async () => {
    const r = parseRange({ from: '2025-12-31', to: '2025-01-01' });
    assert.equal(r.from, '2025-01-01');
    assert.equal(r.to, '2025-12-31');
  });

  await t('parseRange: all-time uses dataBounds and slices to YYYY-MM-DD', async () => {
    // Validator 2026-06-09: the old test expected a raw ISO timestamp
    // but parseRange slices to 10 chars. The current behavior is correct.
    const r = parseRange(
      { preset: 'all-time' },
      { minDate: '2026-06-04T23:59:59.999Z', maxDate: '2026-06-04T23:59:59.999Z' }
    );
    assert.equal(r.from, '2026-06-04');
    assert.equal(r.to, '2026-06-04');
  });

  await t('parseRange: all-time with no dataBounds falls back to current year', async () => {
    const r = parseRange({ preset: 'all-time' });
    const y = new Date().getFullYear();
    assert.equal(r.from, `${y}-01-01`);
    assert.equal(r.to, `${y}-12-31`);
  });

  await t('parseRange: invalid dates fall back to last-6-months default', async () => {
    const r = parseRange({ from: 'not-a-date', to: 'also-not' });
    assert.equal(r.preset, 'last-6-months');
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(r.from));
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(r.to));
  });

  await t('parseRange: empty query returns a valid range with a preset', async () => {
    const r = parseRange({});
    assert.ok(r.from && r.to);
    assert.ok(r.preset);
  });

  await t('parseRange: i18n function translates the label', async () => {
    const r = parseRange({ preset: 'ytd' }, null, (k) => `i18n:${k}`);
    assert.equal(r.label, 'i18n:daterange.ytd');
  });

  await t('parseRange: normalises timestamp suffix to YYYY-MM-DD', async () => {
    const r = parseRange({ from: '2024-03-15T10:30:00.000Z', to: '2024-03-20T00:00:00.000Z' });
    assert.equal(r.from, '2024-03-15');
    assert.equal(r.to, '2024-03-20');
  });

  await t('parseRange: 3-char input is treated as invalid', async () => {
    const r = parseRange({ from: 'abc', to: 'xyz' });
    assert.equal(r.preset, 'last-6-months');
  });

  // ── PRESET_OPTIONS: schema sanity ──
  await t('PRESET_OPTIONS: 8 presets, all keys are unique and well-formed', async () => {
    assert.equal(PRESET_OPTIONS.length, 8);
    const keys = PRESET_OPTIONS.map(p => p[0]);
    assert.equal(new Set(keys).size, 8, 'duplicate preset keys');
    for (const [k, i18n] of PRESET_OPTIONS) {
      assert.ok(k.startsWith('') && /^[a-z0-9-]+$/.test(k), `bad preset key: ${k}`);
      assert.ok(i18n.startsWith('daterange.'), `bad i18n key: ${i18n}`);
    }
  });

  // ── monthsBetween / yearsBetween: pure iteration ──
  await t('monthsBetween: returns 1 entry for same month', async () => {
    const out = monthsBetween('2025-06-01', '2025-06-30');
    assert.equal(out.length, 1);
    assert.equal(out[0].key, '2025-06');
  });

  await t('monthsBetween: returns N+1 entries for N full months', async () => {
    const out = monthsBetween('2025-01-15', '2025-03-10');
    assert.equal(out.length, 3);  // Jan, Feb, Mar
    assert.equal(out[0].key, '2025-01');
    assert.equal(out[2].key, '2025-03');
  });

  await t('monthsBetween: cross-year boundary is correct', async () => {
    const out = monthsBetween('2024-11-01', '2025-02-28');
    assert.equal(out.length, 4);
    assert.equal(out[0].key, '2024-11');
    assert.equal(out[3].key, '2025-02');
  });

  await t('yearsBetween: inclusive list of years', async () => {
    assert.deepEqual(yearsBetween('2023-06-01', '2025-04-30'), [2023, 2024, 2025]);
    assert.deepEqual(yearsBetween('2025-01-01', '2025-12-31'), [2025]);
  });

  // ── periodsBetween: regression for the 2026-06-09 maxPeriods cap bug ──
  await t('periodsBetween: day caps at maxPeriods (regression)', async () => {
    const out = periodsBetween('2026-01-01', '2026-12-31', 'day', 30);
    assert.equal(out.length, 30, `day cap should be 30, got ${out.length}`);
    assert.equal(out[0].key, '2026-01-01');
    assert.equal(out[29].key, '2026-01-30');
  });

  await t('periodsBetween: day default cap is 366 (one non-leap year)', async () => {
    const out = periodsBetween('2026-01-01', '2026-12-31', 'day');
    assert.equal(out.length, 365, `2026 is non-leap; expected 365, got ${out.length}`);
  });

  await t('periodsBetween: month caps at maxPeriods (defensive)', async () => {
    const out = periodsBetween('2000-01-01', '2029-12-31', 'month', 100);
    assert.equal(out.length, 100, `month cap should be 100, got ${out.length}`);
  });

  await t('periodsBetween: week caps at maxPeriods', async () => {
    const out = periodsBetween('2020-01-01', '2026-12-31', 'week', 50);
    assert.equal(out.length, 50);
  });

  await t('periodsBetween: year granularity returns one per calendar year', async () => {
    const out = periodsBetween('1990-01-01', '1999-12-31', 'year');
    assert.equal(out.length, 10);
    assert.equal(out[0].key, '1990');
    assert.equal(out[9].key, '1999');
  });

  await t('periodsBetween: month boundary shape — start/endInclusive/endExclusive align', async () => {
    const out = periodsBetween('2025-01-15', '2025-03-10', 'month');
    assert.equal(out.length, 3);
    assert.equal(out[0].key, '2025-01');
    assert.equal(out[0].start, '2025-01-01');
    assert.equal(out[0].endInclusive, '2025-01-31');
    assert.equal(out[0].endExclusive, '2025-02-01');
    assert.equal(out[1].endInclusive, '2025-02-28');
    assert.equal(out[1].endExclusive, '2025-03-01');
    assert.equal(out[2].endInclusive, '2025-03-31');
    assert.equal(out[2].endExclusive, '2025-04-01');
  });

  await t('periodsBetween: invalid date range returns []', async () => {
    assert.deepEqual(periodsBetween('not-a-date', '2025-12-31'), []);
    assert.deepEqual(periodsBetween('2025-12-31', '2025-01-01'), []);  // from > to
  });

  await t('periodsBetween: 10000-char range is bounded, not infinite', async () => {
    const out = periodsBetween('1990-01-01', '2025-12-31', 'day');
    assert.ok(out.length <= 366, `out.length=${out.length} should be ≤ 366`);
  });
}

// ────────────────────────────────────────────────────────────────────────────
// lib/rule_sets.js
// ────────────────────────────────────────────────────────────────────────────
console.log('=== lib/rule_sets.js ===');
await (async () => {
  const rs = await import('../lib/rule_sets.js');
  const { bootstrapNewUser, DEFAULT_RULES } = await import('../lib/bootstrap.js');

  // Helper: a fresh user with the baseline bootstrap.
  async function makeUser() {
    const { db, ownerId } = await freshDb();
    const r = db.prepare(
      `INSERT INTO users (username, password_hash) VALUES (?, 'x')`
    ).run(`v_${Math.random().toString(36).slice(2, 10)}`);
    const userId = Number(r.lastInsertRowid);
    bootstrapNewUser(db, userId);
    return { db, userId, ownerId };
  }

  // ── getSystemRuleSet / listUserRuleSets / getRuleSet ──
  await t('getSystemRuleSet: returns the system row after seedSystemRuleSet ran', async () => {
    const { db, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const sys = rs.getSystemRuleSet(db);
    assert.ok(sys, 'system set exists');
    assert.equal(sys.is_system, 1);
    assert.equal(sys.name, 'System Default');
  });

  await t('listUserRuleSets: includes user My Rules + the system set', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const sets = rs.listUserRuleSets(db, userId);
    assert.equal(sets.length, 2);
    assert.equal(sets.filter(s => s.is_system).length, 1);
    assert.equal(sets.filter(s => !s.is_system).length, 1);
  });

  await t('getRuleSet: returns null on non-integer setId', async () => {
    const { db, userId } = await makeUser();
    assert.equal(rs.getRuleSet(db, userId, 'abc'), null);
    assert.equal(rs.getRuleSet(db, userId, null), null);
    assert.equal(rs.getRuleSet(db, userId, undefined), null);
  });

  await t('getRuleSet: returns undefined on unknown set id', async () => {
    const { db, userId } = await makeUser();
    // .get() on better-sqlite3 returns undefined when no row matches;
    // getRuleSet passes that through unchanged.
    assert.equal(rs.getRuleSet(db, userId, 999999), undefined);
  });

  // ── listRulesInSet ──
  await t('listRulesInSet: returns exactly DEFAULT_RULES.length for the user My Rules', async () => {
    const { db, userId } = await makeUser();
    // Bootstrap seeds the user's My Rules with DEFAULT_RULES via
    // seedMyRulesFromSystem. listRulesInSet scopes by user_id (the
    // system set is owned by a different user, so passing the system
    // id returns an empty array). My Rules is the right target.
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    const out = rs.listRulesInSet(db, userId, my.id);
    assert.equal(out.length, DEFAULT_RULES.length);
  });

  await t('listRulesInSet: filter q matches pattern, cat_name, match_field, match_type', async () => {
    const { db, userId } = await makeUser();
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    const all = rs.listRulesInSet(db, userId, my.id);
    const catName = all.find(r => r.cat_name).cat_name;
    const out = rs.listRulesInSet(db, userId, my.id, { q: catName });
    assert.ok(out.length > 0 && out.length < all.length, `filtered ${out.length}/${all.length}`);
  });

  await t('listRulesInSet: filter enabled=0 returns no rules', async () => {
    const { db, userId } = await makeUser();
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    const out = rs.listRulesInSet(db, userId, my.id, { enabled: '0' });
    assert.equal(out.length, 0);
  });

  // ── getActiveRuleSetId fallback chain ──
  await t('getActiveRuleSetId: returns My Rules when active_rule_set_id is NULL', async () => {
    const { db, userId } = await makeUser();
    db.prepare(`UPDATE users SET active_rule_set_id = NULL WHERE id = ?`).run(userId);
    const id = rs.getActiveRuleSetId(db, userId);
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    assert.equal(id, my.id);
  });

  await t('getActiveRuleSetId: falls back to system when My Rules is gone too', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    db.prepare(`DELETE FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).run(userId);
    db.prepare(`UPDATE users SET active_rule_set_id = NULL WHERE id = ?`).run(userId);
    const id = rs.getActiveRuleSetId(db, userId);
    const sys = rs.getSystemRuleSet(db);
    assert.equal(id, sys.id);
  });

  // ── createRuleSet / renameRuleSet / activateRuleSet ──
  await t('createRuleSet: throws on empty / too-long / reserved name', async () => {
    const { db, userId } = await makeUser();
    assert.throws(() => rs.createRuleSet(db, userId, ''), /required/);
    assert.throws(() => rs.createRuleSet(db, userId, '   '), /required/);
    assert.throws(() => rs.createRuleSet(db, userId, 'x'.repeat(81)), /too long/);
    assert.throws(() => rs.createRuleSet(db, userId, 'System Default'), /reserved/);
    assert.throws(() => rs.createRuleSet(db, userId, 'system default'), /reserved/i);
  });

  await t('createRuleSet: returns new id, allow duplicate names per user', async () => {
    const { db, userId } = await makeUser();
    const id1 = rs.createRuleSet(db, userId, 'Trading rules');
    const id2 = rs.createRuleSet(db, userId, 'Trading rules');
    assert.ok(Number.isInteger(id1) && id1 > 0);
    assert.notEqual(id1, id2);
  });

  await t('renameRuleSet: renames the set, refuses system set', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const newId = rs.createRuleSet(db, userId, 'old name');
    rs.renameRuleSet(db, userId, newId, 'new name');
    const got = db.prepare(`SELECT name FROM rule_sets WHERE id = ?`).get(newId);
    assert.equal(got.name, 'new name');
    const sys = rs.getSystemRuleSet(db);
    assert.throws(() => rs.renameRuleSet(db, userId, sys.id, 'hijack'), /not editable/);
  });

  await t('renameRuleSet: rejects empty / too-long name', async () => {
    const { db, userId } = await makeUser();
    const id = rs.createRuleSet(db, userId, 'ok');
    assert.throws(() => rs.renameRuleSet(db, userId, id, ''), /required/);
    assert.throws(() => rs.renameRuleSet(db, userId, id, 'x'.repeat(81)), /too long/);
  });

  await t('activateRuleSet: updates active_rule_set_id', async () => {
    const { db, userId } = await makeUser();
    const newId = rs.createRuleSet(db, userId, 'another');
    rs.activateRuleSet(db, userId, newId);
    const u = db.prepare(`SELECT active_rule_set_id FROM users WHERE id = ?`).get(userId);
    assert.equal(u.active_rule_set_id, newId);
  });

  await t('activateRuleSet: throws on unknown set id', async () => {
    const { db, userId } = await makeUser();
    assert.throws(() => rs.activateRuleSet(db, userId, 999999), /not found/);
  });

  // ── deleteRuleSet: REGRESSION for the 2026-06-10 active-set fallback ──
  await t('deleteRuleSet: active set is repointed at a non-deleted set (regression)', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);

    const secondId = rs.createRuleSet(db, userId, 'Second');
    rs.activateRuleSet(db, userId, secondId);
    rs.deleteRuleSet(db, userId, secondId);

    const u = db.prepare(`SELECT active_rule_set_id FROM users WHERE id = ?`).get(userId);
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    assert.equal(u.active_rule_set_id, my.id,
      `expected My Rules (${my.id}), got ${u.active_rule_set_id}`);
    assert.notEqual(u.active_rule_set_id, secondId);
    assert.notEqual(u.active_rule_set_id, null);
  });

  await t('deleteRuleSet: deleting the last non-system set falls back to system set', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);

    const myRulesId = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId).id;
    db.prepare(`DELETE FROM rule_sets WHERE id = ?`).run(myRulesId);
    db.prepare(`UPDATE users SET active_rule_set_id = NULL WHERE id = ?`).run(userId);

    const newId = rs.createRuleSet(db, userId, 'Only set');
    rs.activateRuleSet(db, userId, newId);
    rs.deleteRuleSet(db, userId, newId);

    const sys = rs.getSystemRuleSet(db);
    const u = db.prepare(`SELECT active_rule_set_id FROM users WHERE id = ?`).get(userId);
    assert.equal(u.active_rule_set_id, sys.id,
      `expected system (${sys.id}), got ${u.active_rule_set_id}`);
  });

  await t('deleteRuleSet: deleting a non-active set leaves active_rule_set_id alone', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const a = rs.createRuleSet(db, userId, 'A');
    const b = rs.createRuleSet(db, userId, 'B');
    rs.activateRuleSet(db, userId, a);
    rs.deleteRuleSet(db, userId, b);
    const u = db.prepare(`SELECT active_rule_set_id FROM users WHERE id = ?`).get(userId);
    assert.equal(u.active_rule_set_id, a);
  });

  await t('deleteRuleSet: throws on system set id', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const sys = rs.getSystemRuleSet(db);
    assert.throws(() => rs.deleteRuleSet(db, userId, sys.id), /not editable/);
  });

  // ── duplicateRuleSet ──
  await t('duplicateRuleSet: copies all rules with new ids, re-resolves categories', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    // duplicateRuleSet's source query is `r.user_id = ? OR r.user_id IS NULL`.
    // System rules are owned by the owner (not the user), so duplicating
    // directly from the system set is empty for non-owner users. Duplicate
    // from the user's My Rules (seeded from system) instead — that's the
    // real-world use case ("clone my own rules into a new variant").
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    const newId = rs.duplicateRuleSet(db, userId, my.id, 'My Clone');
    const copy = rs.listRulesInSet(db, userId, newId);
    assert.equal(copy.length, DEFAULT_RULES.length);
    assert.ok(copy.every(r => r.set_category_id != null),
      'all copy rules have a set_category_id (re-resolved)');
  });

  // ── seedMyRulesFromSystem / seedSystemRuleSet / syncSystemRuleSet ──
  await t('seedMyRulesFromSystem: stamps imported_from_sys_id on every imported rule', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    db.prepare(`DELETE FROM rules WHERE rule_set_id IN (SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules')`).run(userId);
    const myId = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId).id;
    rs.seedMyRulesFromSystem(db, userId, myId);
    const all = db.prepare(`SELECT imported_from_sys_id FROM rules WHERE rule_set_id = ?`).all(myId);
    assert.equal(all.length, DEFAULT_RULES.length);
    assert.ok(all.every(r => r.imported_from_sys_id != null),
      'every seeded rule has imported_from_sys_id');
  });

  await t('syncSystemRuleSet: idempotent on a clean system set', async () => {
    const { db, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const r1 = rs.syncSystemRuleSet(db, ownerId);
    const r2 = rs.syncSystemRuleSet(db, ownerId);
    assert.deepEqual(r1, { added: 0, updated: 0, removed: 0 });
    assert.deepEqual(r2, { added: 0, updated: 0, removed: 0 });
  });

  // ── countPullableSystemRules / pullSystemRulesIntoSet ──
  await t('countPullableSystemRules: 0 on a fresh user (all already imported)', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    assert.equal(rs.countPullableSystemRules(db, my.id), 0);
  });

  await t('pullSystemRulesIntoSet: throws on system set, throws on bad ids', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const sys = rs.getSystemRuleSet(db);
    assert.throws(() => rs.pullSystemRulesIntoSet(db, userId, sys.id), /is system/);
    assert.throws(() => rs.pullSystemRulesIntoSet(db, userId, 'abc'), /required/);
    assert.throws(() => rs.pullSystemRulesIntoSet(db, -1, 1), /required/);
  });

  // ── refilterWithSet ──
  await t('refilterWithSet: dryRun returns counts and does not mutate', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);

    db.prepare(`
      INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, currency, flow,
                                description_raw, description_clean, kind)
      VALUES (?, 1, '2025-06-01 12:00:00', -2000, 'EUR', 'out', 'SHELL MATARO', 'SHELL MATARO', 'OTHER')
    `).run(userId);

    const before = db.prepare(`SELECT category_id FROM transactions WHERE user_id = ?`).get(userId).category_id;
    const result = rs.refilterWithSet(db, userId, my.id, { dryRun: true });
    const after = db.prepare(`SELECT category_id FROM transactions WHERE user_id = ?`).get(userId).category_id;

    assert.equal(before, null);
    assert.equal(after, null, 'dryRun must not mutate');
    assert.ok(result.matched_rules && typeof result.matched_rules === 'object');
  });

  await t('refilterWithSet: live run sets category_id on uncategorized txns', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    const gasId = db.prepare(`SELECT id FROM categories WHERE user_id = ? AND name = 'Gas stations'`).get(userId).id;
    db.prepare(`
      INSERT INTO transactions (user_id, source_id, occurred_at, amount_cents, currency, flow,
                                description_raw, description_clean, kind)
      VALUES (?, 1, '2025-06-01 12:00:00', -2000, 'EUR', 'out', 'SHELL MATARO', 'SHELL MATARO', 'OTHER')
    `).run(userId);
    rs.refilterWithSet(db, userId, my.id, { dryRun: false });
    const after = db.prepare(`SELECT category_id FROM transactions WHERE user_id = ?`).get(userId);
    assert.equal(after.category_id, gasId);
  });

  await t('refilterWithSet: throws on non-integer ids', async () => {
    const { db, userId } = await makeUser();
    assert.throws(() => rs.refilterWithSet(db, userId, 'abc'), /required/);
    assert.throws(() => rs.refilterWithSet(db, -1, 1), /required/);
  });

  // ── previewRuleMatches ──
  await t('previewRuleMatches: error on missing field', async () => {
    const { db, userId } = await makeUser();
    const out = rs.previewRuleMatches(db, userId, { matchType: 'contains', matchPattern: 'X' });
    assert.equal(out.matches.length, 0);
    assert.equal(out.total, 0);
    assert.match(out.error, /Missing/);
  });

  await t('previewRuleMatches: error on unsupported match_field', async () => {
    const { db, userId } = await makeUser();
    const out = rs.previewRuleMatches(db, userId, { matchField: 'merchant_id', matchType: 'contains', matchPattern: 'X' });
    assert.match(out.error, /Unsupported/);
  });

  await t('previewRuleMatches: error on invalid regex', async () => {
    const { db, userId } = await makeUser();
    const out = rs.previewRuleMatches(db, userId, { matchField: 'description', matchType: 'regex', matchPattern: '[unclosed' });
    assert.match(out.error, /Invalid regex/);
  });

  // ── diffSystemRulesForUser / applySystemRuleMerge ──
  await t('diffSystemRulesForUser: empty on a fresh user (in sync)', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    assert.deepEqual(rs.diffSystemRulesForUser(db, userId, my.id), []);
  });

  await t('diffSystemRulesForUser: detects an add when system has a rule user lacks', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    db.prepare(`DELETE FROM rules WHERE rule_set_id = ? AND match_pattern = 'SHELL'`).run(my.id);
    const diff = rs.diffSystemRulesForUser(db, userId, my.id);
    const adds = diff.filter(d => d.kind === 'add');
    assert.equal(adds.length, 1);
    assert.equal(adds[0].sys.match_pattern, 'SHELL');
  });

  await t('diffSystemRulesForUser: detects a conflict when user changed the category', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    // Repoint the SHELL rule to a different category.
    const restaurants = db.prepare(`SELECT id FROM categories WHERE user_id = ? AND name = 'Restaurants & bars'`).get(userId).id;
    db.prepare(`UPDATE rules SET set_category_id = ? WHERE rule_set_id = ? AND match_pattern = 'SHELL'`).run(restaurants, my.id);
    const diff = rs.diffSystemRulesForUser(db, userId, my.id);
    const conflicts = diff.filter(d => d.kind === 'conflict');
    assert.ok(conflicts.length >= 1, `expected ≥1 conflict, got ${conflicts.length}`);
  });

  await t('applySystemRuleMerge: take_system overwrites a conflicted user rule', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    const restaurants = db.prepare(`SELECT id FROM categories WHERE user_id = ? AND name = 'Restaurants & bars'`).get(userId).id;
    const shellRule = db.prepare(`SELECT * FROM rules WHERE rule_set_id = ? AND match_pattern = 'SHELL'`).get(my.id);
    db.prepare(`UPDATE rules SET set_category_id = ? WHERE id = ?`).run(restaurants, shellRule.id);
    const sysRule = db.prepare(`SELECT * FROM rules WHERE rule_set_id = (SELECT id FROM rule_sets WHERE is_system=1) AND match_pattern = 'SHELL'`).get();
    rs.applySystemRuleMerge(db, userId, my.id, [
      { sysId: sysRule.id, userId: shellRule.id, kind: 'conflict', action: 'take_system' },
    ]);
    const after = db.prepare(`SELECT set_category_id FROM rules WHERE id = ?`).get(shellRule.id);
    const gas = db.prepare(`SELECT id FROM categories WHERE user_id = ? AND name = 'Gas stations'`).get(userId).id;
    assert.equal(after.set_category_id, gas);
  });

  await t('applySystemRuleMerge: keep_yours on a remove kind clears imported_from_sys_id', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    const shellRule = db.prepare(`SELECT * FROM rules WHERE rule_set_id = ? AND match_pattern = 'SHELL'`).get(my.id);
    rs.applySystemRuleMerge(db, userId, my.id, [
      { sysId: null, userId: shellRule.id, kind: 'remove', action: 'keep_yours' },
    ]);
    const after = db.prepare(`SELECT imported_from_sys_id FROM rules WHERE id = ?`).get(shellRule.id);
    assert.equal(after.imported_from_sys_id, null);
  });

  await t('applySystemRuleMerge: edit action updates the user rule', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    const shellRule = db.prepare(`SELECT * FROM rules WHERE rule_set_id = ? AND match_pattern = 'SHELL'`).get(my.id);
    const newCat = db.prepare(`SELECT id FROM categories WHERE user_id = ? AND name = 'Other expense'`).get(userId).id;
    rs.applySystemRuleMerge(db, userId, my.id, [
      { sysId: null, userId: shellRule.id, kind: 'conflict', action: 'edit', edit: {
        priority: 999, match_field: 'description', match_type: 'starts_with',
        match_pattern: 'SHELL-X', set_category_id: newCat, subcategory: null, notes: 'edited', enabled: 1,
      }},
    ]);
    const after = db.prepare(`SELECT * FROM rules WHERE id = ?`).get(shellRule.id);
    assert.equal(after.match_pattern, 'SHELL-X');
    assert.equal(after.match_type, 'starts_with');
    assert.equal(after.set_category_id, newCat);
    assert.equal(after.priority, 999);
  });

  await t('applySystemRuleMerge: delete action removes the user rule', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    const shellRule = db.prepare(`SELECT * FROM rules WHERE rule_set_id = ? AND match_pattern = 'SHELL'`).get(my.id);
    rs.applySystemRuleMerge(db, userId, my.id, [
      { sysId: null, userId: shellRule.id, kind: 'remove', action: 'delete' },
    ]);
    const after = db.prepare(`SELECT * FROM rules WHERE id = ?`).get(shellRule.id);
    assert.equal(after, undefined);
  });

  await t('applySystemRuleMerge: throws on non-array decisions', async () => {
    const { db, userId, ownerId } = await makeUser();
    rs.seedSystemRuleSet(db, ownerId);
    const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(userId);
    assert.throws(() => rs.applySystemRuleMerge(db, userId, my.id, 'nope'), /array/);
  });

  // ── topUpAllUsersWithDefaults: retired (must throw, not silently do the wrong thing) ──
  await t('topUpAllUsersWithDefaults: throws on use (retired)', async () => {
    const { db } = await makeUser();
    assert.throws(() => rs.topUpAllUsersWithDefaults(db), /retired/);
  });
})();

// ────────────────────────────────────────────────────────────────────────────
// lib/migrate.js
// ────────────────────────────────────────────────────────────────────────────
console.log('=== lib/migrate.js ===');
{
  const m = await import('../lib/migrate.js');
  const { bootstrapNewUser, DEFAULT_RULES } = await import('../lib/bootstrap.js');

  // ── runMigrations: idempotent on a fresh schema ──
  await t('runMigrations: idempotent on a fresh schema (no-op on second run)', async () => {
    const { db } = await freshDb();
    await m.runMigrations(db, OWNER_USERNAME);
    const sysBefore = db.prepare(`SELECT id FROM rule_sets WHERE is_system = 1`).get();
    const catsBefore = db.prepare(`SELECT COUNT(*) AS c FROM categories`).get().c;
    await m.runMigrations(db, OWNER_USERNAME);
    const sysAfter = db.prepare(`SELECT id FROM rule_sets WHERE is_system = 1`).get();
    const catsAfter = db.prepare(`SELECT COUNT(*) AS c FROM categories`).get().c;
    assert.equal(sysBefore.id, sysAfter.id, 'system set id should not change');
    assert.equal(catsBefore, catsAfter, 'category count should not grow');
  });

  // ── migrateUserBackfill: REGRESSION for the 2026-06-10 half-state bug ──
  await t('migrateUserBackfill: re-run with sources present, categories missing (regression)', async () => {
    const { db } = await freshDb();
    // Wipe and re-create a user in half state.
    db.prepare(`DELETE FROM users WHERE username = ?`).run(OWNER_USERNAME);
    const r = db.prepare(
      `INSERT INTO users (username, password_hash) VALUES (?, 'x')`
    ).run('hbst_v1');
    const u = Number(r.lastInsertRowid);
    bootstrapNewUser(db, u);
    db.prepare(`DELETE FROM categories WHERE user_id = ?`).run(u);
    assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM categories WHERE user_id = ?`).get(u).c, 0);
    // Re-run the user-backfill migration. Should not throw and should restore categories.
    const fixed = await m.runMigrations(db, OWNER_USERNAME);
    assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM categories WHERE user_id = ?`).get(u).c, 22,
      'categories should be restored to 22');
    assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM sources WHERE user_id = ?`).get(u).c, 3,
      'sources should still be 3 (no dupes)');
  });

  await t('migrateUserBackfill: re-run with categories present, sources missing', async () => {
    const { db } = await freshDb();
    db.prepare(`DELETE FROM users WHERE username = ?`).run(OWNER_USERNAME);
    const r = db.prepare(`INSERT INTO users (username, password_hash) VALUES (?, 'x')`).run('hbst_v2');
    const u = Number(r.lastInsertRowid);
    bootstrapNewUser(db, u);
    db.prepare(`DELETE FROM sources WHERE user_id = ?`).run(u);
    await m.runMigrations(db, OWNER_USERNAME);
    assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM sources WHERE user_id = ?`).get(u).c, 3);
    assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM categories WHERE user_id = ?`).get(u).c, 22);
  });

  await t('migrateUserBackfill: re-run with both gone restores both', async () => {
    const { db } = await freshDb();
    db.prepare(`DELETE FROM users WHERE username = ?`).run(OWNER_USERNAME);
    const r = db.prepare(`INSERT INTO users (username, password_hash) VALUES (?, 'x')`).run('hbst_v3');
    const u = Number(r.lastInsertRowid);
    bootstrapNewUser(db, u);
    db.prepare(`DELETE FROM sources WHERE user_id = ?`).run(u);
    db.prepare(`DELETE FROM categories WHERE user_id = ?`).run(u);
    await m.runMigrations(db, OWNER_USERNAME);
    assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM categories WHERE user_id = ?`).get(u).c, 22);
    assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM sources WHERE user_id = ?`).get(u).c, 3);
  });

  await t('migrateUserBackfill: leaves a fully-bootstrapped user alone', async () => {
    const { db } = await freshDb();
    db.prepare(`DELETE FROM users WHERE username = ?`).run(OWNER_USERNAME);
    const r = db.prepare(`INSERT INTO users (username, password_hash) VALUES (?, 'x')`).run('hbst_v4');
    const u = Number(r.lastInsertRowid);
    bootstrapNewUser(db, u);
    const rulesBefore = db.prepare(`SELECT COUNT(*) AS c FROM rules WHERE user_id = ?`).get(u).c;
    await m.runMigrations(db, OWNER_USERNAME);
    const rulesAfter = db.prepare(`SELECT COUNT(*) AS c FROM rules WHERE user_id = ?`).get(u).c;
    assert.equal(rulesBefore, rulesAfter, 'rules count must not grow on a fully-bootstrapped user');
  });

  // ── migrateMultiUser: idempotent (re-running is a no-op) ──
  await t('migrateMultiUser: idempotent on a schema that already has user_id', async () => {
    const { db } = await freshDb();
    await m.runMigrations(db, OWNER_USERNAME);
    const catsBefore = db.prepare(`SELECT COUNT(*) AS c FROM categories`).get().c;
    await m.runMigrations(db, OWNER_USERNAME);
    const catsAfter = db.prepare(`SELECT COUNT(*) AS c FROM categories`).get().c;
    assert.equal(catsBefore, catsAfter);
  });

  // ── migrateUserLocale: idempotent ──
  await t('migrateUserLocale: idempotent, column already present', async () => {
    const { db } = await freshDb();
    await m.runMigrations(db, OWNER_USERNAME);
    const colBefore = db.prepare(`SELECT 1 FROM pragma_table_info('users') WHERE name='locale'`).get();
    assert.ok(colBefore, 'locale column should exist after first run');
    await m.runMigrations(db, OWNER_USERNAME);
    const colAfter = db.prepare(`SELECT 1 FROM pragma_table_info('users') WHERE name='locale'`).get();
    assert.ok(colAfter);
  });

  // ── system set: exists, has DEFAULT_RULES rules ──
  await t('runMigrations: creates the system set with DEFAULT_RULES rules', async () => {
    const { db } = await freshDb();
    await m.runMigrations(db, OWNER_USERNAME);
    const sys = db.prepare(`SELECT id FROM rule_sets WHERE is_system = 1`).get();
    assert.ok(sys);
    const count = db.prepare(`SELECT COUNT(*) AS c FROM rules WHERE rule_set_id = ?`).get(sys.id).c;
    assert.equal(count, DEFAULT_RULES.length);
  });

  // ── end state: every user has a My Rules set, every rule stamped ──
  await t('runMigrations: every user has a My Rules set and an active_rule_set_id', async () => {
    const { db } = await freshDb();
    db.prepare(`DELETE FROM users WHERE username = ?`).run(OWNER_USERNAME);
    const r1 = db.prepare(`INSERT INTO users (username, password_hash) VALUES (?, 'x')`).run('mig_u1');
    const r2 = db.prepare(`INSERT INTO users (username, password_hash) VALUES (?, 'x')`).run('mig_u2');
    const u1 = Number(r1.lastInsertRowid);
    const u2 = Number(r2.lastInsertRowid);
    await m.runMigrations(db, OWNER_USERNAME);
    for (const u of [u1, u2]) {
      const my = db.prepare(`SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules'`).get(u);
      assert.ok(my, `user ${u} has My Rules`);
      const uRow = db.prepare(`SELECT active_rule_set_id FROM users WHERE id = ?`).get(u);
      assert.equal(uRow.active_rule_set_id, my.id);
    }
  });

  // ── rule-provenance: every user rule linked where it should be ──
  await t('runMigrations: every user rule whose content matches a system rule has imported_from_sys_id', async () => {
    const { db } = await freshDb();
    db.prepare(`DELETE FROM users WHERE username = ?`).run(OWNER_USERNAME);
    const r = db.prepare(`INSERT INTO users (username, password_hash) VALUES (?, 'x')`).run('mig_u3');
    const u = Number(r.lastInsertRowid);
    bootstrapNewUser(db, u);
    await m.runMigrations(db, OWNER_USERNAME);
    const sys = db.prepare(`SELECT id FROM rule_sets WHERE is_system = 1`).get();
    const sysByFp = new Map(
      db.prepare(`SELECT id, match_field, match_type, match_pattern FROM rules WHERE rule_set_id = ?`)
        .all(sys.id).map(r => [`${r.match_field}\0${r.match_type}\0${r.match_pattern}`, r.id])
    );
    const userRules = db.prepare(`SELECT id, match_field, match_type, match_pattern, imported_from_sys_id FROM rules WHERE user_id = ?`).all(u);
    for (const r of userRules) {
      const fp = `${r.match_field}\0${r.match_type}\0${r.match_pattern}`;
      if (sysByFp.has(fp)) {
        assert.equal(r.imported_from_sys_id, sysByFp.get(fp),
          `user rule ${r.id} should be linked to system rule ${sysByFp.get(fp)}`);
      }
    }
  });
}

// ── self-report ────────────────────────────────────────────────────────────
const total = pass + fail;
console.log(`\nVALIDATION ${fail === 0 ? 'PASS' : 'FAIL'} ${pass}/${total} in ${Date.now() - t0}ms`);
process.exit(fail === 0 ? 0 : 1);
