// app/routes/reports.js
// Reports page: aggregate breakdowns, top expenses, top merchants,
// cumulative net, and a per-period gains/losses table at a
// user-selected granularity (week / month / year).

import {
  dataBounds, totalsInRange, monthlyBreakdown, yearlyBreakdown,
  topExpenseCategories, topMerchants, cumulativeNet, granularityBreakdown,
  normalizeGranularity,
} from '../../lib/analytics.js';
import { parseRange, PRESET_OPTIONS } from '../../lib/daterange.js';

export async function register(app, ctx) {
  const { db, render, viewCtx, requireAuth } = ctx;

  app.get('/reports', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.user.id;
    const bounds = dataBounds(db, userId);
    const { resolveLocale, makeT } = await import('../../lib/i18n.js');
    const t = makeT(resolveLocale({ user: req.user, cookies: req.cookies || {}, headers: req.headers || {} }));
    const range = parseRange(req.query || {}, bounds, t);
    const { from, to } = range;

    const granularity = normalizeGranularity(req.query?.granularity);
    // Row limit for the per-period table. 0 = show all (the table is
    // scrollable, but huge ranges at 'day' granularity would be a UX
    // nightmare; we cap with a friendly warning instead).
    const limit = Math.max(0, Math.min(2000, parseInt(req.query?.limit, 10) || 0));

    const totals       = totalsInRange(db, userId, from, to);
    const monthly      = monthlyBreakdown(db, userId, from, to);
    const yearly       = yearlyBreakdown(db, userId, from, to);
    const topCats      = topExpenseCategories(db, userId, from, to, 12);
    const topMerchRows = topMerchants(db, userId, from, to, 15);
    const cumulative   = cumulativeNet(db, userId, from, to);
    // Per-period gains/losses at the user-chosen granularity. We
    // compute the full set then slice to `limit` (newest first) so
    // the table stays bounded. The chart and the totals still use
    // the full period.
    const allPeriods = granularityBreakdown(db, userId, from, to, granularity);
    const periodRows = limit > 0 ? allPeriods.slice(0, limit) : allPeriods;
    const truncated  = limit > 0 && allPeriods.length > limit;

    reply.type('text/html').send(render('reports', viewCtx(req, {
      title: 'Reports',
      range,
      presets: PRESET_OPTIONS,
      granularity,
      limit,
      truncated,
      totals,
      monthly,
      yearly,
      topCats,
      topMerchRows,
      cumulative,
      periodRows,
    })));
  });
}
