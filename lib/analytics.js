// lib/analytics.js
// SQL helpers for the dashboard and reports. All amounts in cents.
//
// Every function in this file takes a `userId` after the `db` argument.
// Each SQL query filters by `user_id = ?` so users can only see their
// own data. The `userId` is required — passing `null` or `undefined`
// throws a guard at the top of each function, so a missed refactor
// shows up loud and early.

import { monthsBetween, yearsBetween, periodsBetween } from './daterange.js';
import { toMajor, toMinor } from './money.js';

function requireUser(userId) {
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new Error('analytics: userId is required and must be a positive integer');
  }
  return userId;
}

/** Return the min and max date (ISO strings) of all transactions. */
export function dataBounds(db, userId) {
  requireUser(userId);
  const r = db.prepare(`
    SELECT MIN(occurred_at) AS minDate, MAX(occurred_at) AS maxDate
    FROM transactions
    WHERE user_id = ?
  `).get(userId);
  return { minDate: r?.minDate || null, maxDate: r?.maxDate || null };
}

/** Totals in the [from, to] range (inclusive). */
export function totalsInRange(db, userId, from, to) {
  requireUser(userId);
  const row = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN flow='in'  THEN amount_cents ELSE 0 END), 0) AS i,
      COALESCE(SUM(CASE WHEN flow='out' THEN amount_cents ELSE 0 END), 0) AS o,
      COUNT(*) AS cnt
    FROM transactions
    WHERE user_id = ? AND date(occurred_at) >= date(?) AND date(occurred_at) <= date(?)
  `).get(userId, from, to);
  return {
    in_cents:  row.i || 0,
    out_cents: row.o || 0,         // negative
    net_cents: (row.i || 0) + (row.o || 0),
    count: row.cnt || 0,
  };
}

/** Per-month income/expense for the range. */
export function monthlyBreakdown(db, userId, from, to) {
  requireUser(userId);
  const months = monthsBetween(from, to);
  const stmt = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN flow='in'  THEN amount_cents ELSE 0 END), 0) AS i,
      COALESCE(SUM(CASE WHEN flow='out' THEN amount_cents ELSE 0 END), 0) AS o
    FROM transactions
    WHERE user_id = ? AND occurred_at >= ? AND occurred_at < ?
  `);
  return months.map(m => {
    const r = stmt.get(userId, m.start, m.end);
    return {
      ...m,
      in_eur:  toMajor(r.i || 0),
      out_eur: toMajor(-(r.o || 0)),
      net_eur: toMajor((r.i || 0) + (r.o || 0)),
    };
  });
}

/** Per-year P/L. */
export function yearlyBreakdown(db, userId, from, to) {
  requireUser(userId);
  const years = yearsBetween(from, to);
  const stmt = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN flow='in'  THEN amount_cents ELSE 0 END), 0) AS i,
      COALESCE(SUM(CASE WHEN flow='out' THEN amount_cents ELSE 0 END), 0) AS o
    FROM transactions
    WHERE user_id = ? AND occurred_at >= ? AND occurred_at <= ?
  `);
  return years.map(y => {
    const r = stmt.get(userId, `${y}-01-01`, `${y}-12-31`);
    const inc = r.i || 0;
    const out = r.o || 0;          // negative
    const net = inc + out;
    const savingsRate = inc > 0 ? net / inc : 0;
    return {
      year: y,
      in_eur:  toMajor(inc),
      out_eur: toMajor(-out),
      net_eur: toMajor(net),
      savings_rate: savingsRate,
    };
  }).reverse();   // newest year first
}

/**
 * Per-period P/L at a user-chosen granularity (day | week | month | year).
 *
 * Returns an array of rows ordered newest first. Each row has:
 *   { key, label, start, end, in_eur, out_eur, net_eur, savings_rate, count }
 *
 * The `key` is a stable id (e.g. '2026-W23', '2026-06', '2026', '2026-06-07').
 * `start`/`end` are ISO dates usable in URL filters and SQLite compares
 * (end is exclusive, so we pass `endExclusive` for the upper SQL bound).
 */
export function granularityBreakdown(db, userId, from, to, granularity = 'month') {
  requireUser(userId);
  const g = String(granularity || 'month');
  const periods = periodsBetween(from, to, g);
  // For day/week/month we use an inclusive lower / exclusive upper compare on
  // full ISO timestamps, which is correct for lex string comparison.
  // For year we use date() wrappers for the same reason as the rest of the
  // analytics: it keeps end-of-year txns included.
  const useDateWrapper = (g === 'year');
  const sql = useDateWrapper
    ? `SELECT
         COALESCE(SUM(CASE WHEN flow='in'  THEN amount_cents ELSE 0 END), 0) AS i,
         COALESCE(SUM(CASE WHEN flow='out' THEN amount_cents ELSE 0 END), 0) AS o,
         COUNT(*) AS cnt
       FROM transactions
       WHERE user_id = ? AND date(occurred_at) >= date(?) AND date(occurred_at) <= date(?)`
    : `SELECT
         COALESCE(SUM(CASE WHEN flow='in'  THEN amount_cents ELSE 0 END), 0) AS i,
         COALESCE(SUM(CASE WHEN flow='out' THEN amount_cents ELSE 0 END), 0) AS o,
         COUNT(*) AS cnt
       FROM transactions
       WHERE user_id = ? AND occurred_at >= ? AND occurred_at < ?`;
  const stmt = db.prepare(sql);
  const rows = periods.map(p => {
    const params = useDateWrapper ? [userId, p.start, p.endInclusive] : [userId, p.start, p.endExclusive];
    const r = stmt.get(...params);
    const inc = r.i || 0;
    const out = r.o || 0;
    const net = inc + out;
    return {
      key: p.key,
      label: p.label,
      start: p.start,
      end: p.endInclusive,        // inclusive end (the last day of the period)
      endExclusive: p.endExclusive,
      in_eur: toMajor(inc),
      out_eur: toMajor(-out),
      net_eur: toMajor(net),
      savings_rate: inc > 0 ? net / inc : 0,
      count: r.cnt || 0,
    };
  });
  return rows.reverse();   // newest first
}

/** Validate a granularity string; falls back to 'year' for unknown values. */
export function normalizeGranularity(g) {
  return ['day', 'week', 'month', 'year'].includes(g) ? g : 'year';
}

/** Top expense categories in the range. */
export function topExpenseCategories(db, userId, from, to, limit = 10) {
  requireUser(userId);
  const rows = db.prepare(`
    SELECT c.id, c.name, c.color, SUM(t.amount_cents) AS total_cents, COUNT(*) AS cnt
    FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.user_id = ? AND t.flow='out' AND date(t.occurred_at) >= date(?) AND date(t.occurred_at) <= date(?)
    GROUP BY c.id
    ORDER BY total_cents ASC
    LIMIT ?
  `).all(userId, from, to, limit);
  return rows.map(r => ({
    ...r,
    total_eur: toMajor(r.total_cents),
  }));
}

/** Top merchants by spend in the range. */
export function topMerchants(db, userId, from, to, limit = 15) {
  requireUser(userId);
  const rows = db.prepare(`
    SELECT
      COALESCE(m.name, t.description_clean) AS merchant,
      c.name AS cat_name,
      c.color AS cat_color,
      SUM(t.amount_cents) AS total_cents,
      COUNT(*) AS cnt
    FROM transactions t
    LEFT JOIN merchants  m ON m.id = t.merchant_id
    LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.user_id = ? AND t.flow='out' AND date(t.occurred_at) >= date(?) AND date(t.occurred_at) <= date(?)
    GROUP BY COALESCE(m.name, t.description_clean)
    ORDER BY total_cents ASC
    LIMIT ?
  `).all(userId, from, to, limit);
  return rows.map(r => ({
    ...r,
    total_eur: toMajor(r.total_cents),
  }));
}

/** Cumulative net (in - out) over time, one point per month. */
export function cumulativeNet(db, userId, from, to) {
  requireUser(userId);
  // First compute per-month net
  const months = monthlyBreakdown(db, userId, from, to);
  let running = 0;
  return months.map(m => {
    // amount_cents for "net" of the month
    // toMinor (not Math.round(* 100)) — half-cent rounding survives IEEE 754.
    const netCents = toMinor(m.net_eur);
    running += netCents;
    return {
      ...m,
      cum_net_eur: toMajor(running),
    };
  });
}

/**
 * Wealth over time, one point per month.
 *
 * Liquid:    spendable money right now. For each source:
 *              liquid_source = starting_balance_cents + SUM(transactions in source)
 *            Summed across sources this gives the per-account current
 *            balance, which is the user-visible "cash I have" view.
 *            Note that BUYs in the Investments category reduce liquid
 *            (they convert cash into an investment), so we DO include
 *            them in the per-account delta — they are part of "all
 *            transactions" even though they also feed the deployed KPI.
 * Deployed:  money tied up in assets = cost basis of the Investments category.
 *            A BUY of -100 € adds 100 € to deployed. A SELL of +90 € reduces
 *            deployed by 90 € (you recovered that much cost basis).
 * Total:     liquid + deployed = net worth at the broker.
 *
 * Stored in cents. Returned in major units (€/€) for templates.
 */
export function wealthSeries(db, userId, from = null, to = null) {
  requireUser(userId);
  const invCat = db.prepare(`SELECT id FROM categories WHERE user_id = ? AND name = 'Investments'`).get(userId);
  const invCatId = invCat?.id ?? null;

  // Seed liquid with the per-source starting balance, then walk all
  // transactions adding their deltas to liquid. BUYs in the Investments
  // category reduce liquid (cash → investment) and increase deployed.
  const startingBalances = db.prepare(`
    SELECT COALESCE(SUM(starting_balance_cents), 0) AS s
    FROM sources WHERE user_id = ?
  `).get(userId).s || 0;

  const rows = db.prepare(`
    SELECT date(occurred_at) AS day, amount_cents, category_id
    FROM transactions
    WHERE user_id = ?
    ORDER BY occurred_at, id
  `).all(userId);

  let liquid = startingBalances;
  let deployed = 0;
  const daily = [];
  for (const r of rows) {
    if (invCatId !== null && r.category_id === invCatId) {
      // Investments category: amount is negative for BUY, positive for SELL.
      // Deployed = -sum of these (positive number, money tied up).
      deployed += -r.amount_cents;
    }
    // Liquid gets EVERY transaction's delta (including investments, which
    // reduce liquid because they convert cash into assets). This is the
    // "money you can actually spend right now" view, per-account summed.
    liquid += r.amount_cents;
    daily.push({ day: r.day, liquid_cents: liquid, deployed_cents: deployed });
  }

  // Collapse to month-end points (last day of each month seen).
  const byMonth = new Map();
  for (const d of daily) {
    const ym = d.day.slice(0, 7);
    const prev = byMonth.get(ym);
    if (!prev || d.day >= prev.day) byMonth.set(ym, d);
  }

  // Per-month income/expense flows (not cumulative). Pre-compute all months
  // in a single SQL pass, then merge into the series. The income/expense
  // for a month is the flow that happened *during* that month, not the
  // cumulative value at end of month.
  const flowStmt = db.prepare(`
    SELECT
      substr(occurred_at, 1, 7) AS ym,
      COALESCE(SUM(CASE WHEN flow='in'  THEN amount_cents ELSE 0 END), 0) AS i,
      COALESCE(SUM(CASE WHEN flow='out' THEN amount_cents ELSE 0 END), 0) AS o
    FROM transactions
    WHERE user_id = ?
    GROUP BY substr(occurred_at, 1, 7)
  `);
  const flows = new Map();
  for (const f of flowStmt.all(userId)) {
    flows.set(f.ym, { in_eur: toMajor(f.i || 0), out_eur: toMajor(-(f.o || 0)) });
  }

  let allSeries = [...byMonth.values()].sort((a, b) => a.day.localeCompare(b.day)).map(d => {
    const ym = d.day.slice(0, 7);
    const f = flows.get(ym) || { in_eur: 0, out_eur: 0 };
    return {
      key: d.day.slice(0, 7),
      label: monthLabel(d.day),
      day: d.day,
      liquid_eur:   toMajor(d.liquid_cents),
      deployed_eur: toMajor(d.deployed_cents),
      total_eur:    toMajor(d.liquid_cents + d.deployed_cents),
      income_eur:   f.in_eur,
      expense_eur:  f.out_eur,
    };
  });

  // If a range is supplied, slice the series to months that overlap [from, to].
  // Wealth values remain the all-time-at-end-of-month (they are stocks, not
  // flows), so the user still sees the absolute balance for each month-end
  // even if the month is outside the filter — but the chart will only render
  // the months inside the filter.
  if (from || to) {
    const fromKey = from ? from.slice(0, 7) : '0000-00';
    const toKey   = to   ? to.slice(0, 7)   : '9999-99';
    allSeries = allSeries.filter(s => s.key >= fromKey && s.key <= toKey);
  }

  const series = allSeries;
  const currentLiquid   = liquid;
  const currentDeployed = deployed;
  return {
    series,
    liquid_cents:   currentLiquid,
    deployed_cents: currentDeployed,
    total_cents:    currentLiquid + currentDeployed,
    liquid_eur:     toMajor(currentLiquid),
    deployed_eur:   toMajor(currentDeployed),
    total_eur:      toMajor(currentLiquid + currentDeployed),
  };
}

function monthLabel(isoDate) {
  const [y, m] = isoDate.split('-');
  const d = new Date(parseInt(y), parseInt(m) - 1, 1);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString('en-US', { month: 'short' }) + (sameYear ? '' : ` ${String(y).slice(2)}`);
}

/**
 * "Real disposable income" for a range: net of (income - real spend).
 *
 * Category ids are user-specific (different users have different
 * category ids for the same logical bucket), so we look them up by
 * name and exclude the right ones per call.
 *
 * Excluded from BOTH sides (a wash — moving your own money around):
 *   - Transfers to accounts    (own-acct out)
 *   - Investments
 *   - Transfers from accounts  (own-acct in)
 *
 * Counted as real money: everything else with a category, plus
 * Uncategorized (you spent it, you just haven't labelled it).
 */
export function realDisposableInRange(db, userId, from, to) {
  requireUser(userId);
  // Pull this user's category ids by name. We do it in one query so the
  // SQL stays simple.
  const catIds = db.prepare(`
    SELECT name, id FROM categories WHERE user_id = ?
  `).all(userId).reduce((acc, r) => { acc[r.name] = r.id; return acc; }, {});
  const exclude = [
    catIds['Transfers to accounts'],
    catIds['Investments'],
    catIds['Transfers from accounts'],
  ].filter(Number.isInteger);
  const placeholders = exclude.map(() => '?').join(',') || 'NULL';
  const sql = `
    SELECT
      COALESCE(SUM(CASE
        WHEN flow='in' AND category_id IS NOT NULL AND category_id NOT IN (${placeholders})
        THEN amount_cents ELSE 0 END), 0) AS i,
      COALESCE(SUM(CASE
        WHEN flow='out' AND category_id IS NOT NULL AND category_id NOT IN (${placeholders})
        THEN amount_cents ELSE 0 END), 0) AS o
    FROM transactions
    WHERE user_id = ? AND date(occurred_at) >= date(?) AND date(occurred_at) <= date(?)
  `;
  const row = db.prepare(sql).get(...exclude, ...exclude, userId, from, to);
  return {
    income_cents:    row.i || 0,
    expense_cents:   row.o || 0,    // negative
    net_cents:       (row.i || 0) + (row.o || 0),
    income_eur:      toMajor(row.i || 0),
    expense_eur:     toMajor(-(row.o || 0)),
    net_eur:         toMajor((row.i || 0) + (row.o || 0)),
  };
}
