// app/routes/dashboard.js
// The root route. Date-filter-aware cashflow + wealth chart, plus a
// 10-row "recent transactions" peek that ignores the date range.

import { dataBounds, totalsInRange, monthlyBreakdown, realDisposableInRange,
         topExpenseCategories, wealthSeries } from '../../lib/analytics.js';
import { parseRange, PRESET_OPTIONS, QUICK_TAB_PRESETS } from '../../lib/daterange.js';
import { fmtEur } from '../context.js';
import { formatMoney, formatCompact } from '../../lib/money.js';

// Format a money value for the soft-refresh API: returns the full
// form (for the wide-viewport data-full swap), the compact form
// (for narrow viewports), and the color class. The formatters are
// the same ones the view templates use, so the client never has
// to re-implement the formatting rules.

// fmtStat (no + for positive) — used by Net, Real disposable,
// Liquid, Deployed, Wealth, and the wealth card's header.
function fmtStat(cents) {
  if (cents == null) return '€0.00';
  if (cents < 0) return '-' + fmtEur(-cents);
  return fmtEur(cents);
}
function moneyClass(cents) {
  if (cents > 0) return 'pos';
  if (cents < 0) return 'neg';
  return '';
}
function fmtKpi(cents) {
  return {
    full:    fmtStat(cents),
    compact: formatCompact(cents),
    klass:   moneyClass(cents),
  };
}
// Income uses fmtSigned (always shows a + for positive values;
// expenses and stats use fmtStat which omits the + for positives).
function fmtKpiIncome(cents) {
  return {
    full:    formatMoney(cents, 'EUR', { signed: true }),
    compact: formatCompact(cents),
    klass:   moneyClass(cents),
  };
}
function fmtKpiExpense(cents) {
  // The dashboard template renders expenses as `data-full="-<euros>"`
  // and the textContent as `{{fmtCompact(-outCents)}}` — the negative
  // sign lives in a different place. Mirror that exactly so the
  // client swap works without changes.
  return {
    full:    '-' + fmtEur(Math.abs(cents)),
    compact: formatCompact(-cents),
    klass:   'neg',
  };
}

// Helper: compute the same dashboard data the GET / handler does.
// Used by both the full page render and the JSON-only API endpoint,
// so the two views never drift apart.
async function buildDashboardData(db, req) {
  const userId = req.user.id;
  const bounds = dataBounds(db, userId);
  // Resolve locale once and bind t() so both parseRange() (for the
  // "Showing: <preset>" line) and the view templates get a
  // consistent translator.
  const { resolveLocale, makeT } = await import('../../lib/i18n.js');
  const t = makeT(resolveLocale({ user: req.user, cookies: req.cookies || {}, headers: req.headers || {} }));
  const range = parseRange(req.query || {}, bounds, t);
  const { from, to } = range;

  const totals = totalsInRange(db, userId, from, to);
  const realDisposable = realDisposableInRange(db, userId, from, to);
  // wealthSeries respects the date filter for the chart series (so
  // the chart and the date filter stay in sync), but the headline
  // KPIs (Liquid/Deployed/Wealth) always reflect the current
  // all-time state — those are stocks, not flows, and shouldn't
  // change when the user changes the period.
  const wealth = wealthSeries(db, userId, from, to);
  const monthly = monthlyBreakdown(db, userId, from, to);
  const topCats = topExpenseCategories(db, userId, from, to, 8);
  const uncatCount = db.prepare(
    `SELECT COUNT(*) AS c FROM transactions WHERE user_id = ? AND category_id IS NULL`
  ).get(userId).c;

  // Recent transactions (always last 10, regardless of date range)
  const recent = db.prepare(`
    SELECT t.id, date(t.occurred_at) AS date, t.description_raw AS description, t.amount_cents,
           c.name AS cat_name, c.color AS cat_color
    FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.user_id = ?
    ORDER BY t.occurred_at DESC, t.id DESC LIMIT 10
  `).all(userId);

  return { range, inCents: totals.in_cents, outCents: totals.out_cents,
           netCents: totals.net_cents, realDisposable, wealth, uncatCount,
           monthly, topCats, recent };
}

export async function register(app, ctx) {
  const { db, render, viewCtx, requireAuth } = ctx;

  app.get('/', { preHandler: requireAuth }, async (req, reply) => {
    const data = await buildDashboardData(db, req);
    reply.type('text/html').send(render('dashboard', viewCtx(req, {
      title: 'Dashboard',
      presets: PRESET_OPTIONS,
      // Quick-tab presets drive the Trading 212-style button row
      // above the charts. The active one is derived in the view
      // template by matching `range.preset` (custom → no active).
      quickTabs: QUICK_TAB_PRESETS,
      ...data,
    })));
  });

  // JSON endpoint for the soft-refresh flow: the dashboard fetches
  // this when the user clicks a date-range tab or submits the
  // custom-range form, so the page doesn't have to reload (which
  // would scroll back to the top and reset the current chart).
  // Returns the raw chart datasets PLUS pre-formatted KPI strings
  // so the client doesn't have to re-implement the formatting
  // rules.
  app.get('/api/dashboard/data', { preHandler: requireAuth }, async (req, reply) => {
    const data = await buildDashboardData(db, req);
    const { recent, inCents, outCents, netCents, realDisposable, wealth, uncatCount } = data;
    reply.type('application/json').send({
      range: data.range,
      kpi: {
        income:    fmtKpiIncome(inCents),
        expenses:  fmtKpiExpense(outCents),
        net:       fmtKpi(netCents),
        realDisp:  fmtKpi(realDisposable.net_cents),
        liquid:    fmtKpi(wealth.liquid_cents),
        deployed:  fmtKpi(wealth.deployed_cents),
        wealth:    fmtKpi(wealth.total_cents),
        uncat:     uncatCount,
      },
      // The wealth chart card's header shows the three KPIs in
      // a compact one-line form ("Wealth: €760.05"). The client
      // needs that string too so it can update the header
      // without re-computing it.
      wealthHeader: {
        liquidFull:   fmtStat(wealth.liquid_cents),
        deployedFull: fmtStat(wealth.deployed_cents),
        totalFull:    fmtStat(wealth.total_cents),
        liquidClass:  moneyClass(wealth.liquid_cents),
        deployedClass:moneyClass(wealth.deployed_cents),
        totalClass:   moneyClass(wealth.total_cents),
      },
      // `wealth` is the chart series (Liquid/Deployed over time);
      // `monthly` is the bar chart; `topCats` is the doughnut.
      // The shape matches the server-side view context.
      wealth:   data.wealth,
      monthly:  data.monthly,
      topCats:  data.topCats,
    });
  });
}
