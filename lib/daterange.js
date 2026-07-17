// lib/daterange.js
// Date range parsing for dashboards/reports.
// Supports both explicit from/to (YYYY-MM-DD) and preset names.

const PRESETS = {
  'this-month':     () => monthRange(0, 0),
  'last-month':     () => monthRange(1, 1),
  'last-3-months':  () => rollingRange(3),
  'last-6-months':  () => rollingRange(6),
  'last-12-months': () => rollingRange(12),
  'ytd':            () => yearRange(0),
  'last-year':      () => yearRange(1),
  'all-time':       null,   // special: resolved at query time from data bounds
  // Quick tab presets (1W, 1M, 1Y, 5Y, MAX) live in the same map so
  // the dashboard's tab row and the custom-date picker share one
  // resolution path. The tab labels are short ('1W' / '1M' / etc.) —
  // those live in the dashboard view template, not in parseRange().
  '1w':             () => rollingDays(7),
  '1m':             () => rollingRange(1),
  '1y':             () => rollingRange(12),
  '5y':             () => rollingYears(5),
};

function monthRange(startMonthsAgo, endMonthsAgo) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - startMonthsAgo, 1);
  const end   = new Date(now.getFullYear(), now.getMonth() - endMonthsAgo + 1, 0); // last day of end month
  return { from: iso(start), to: iso(end) };
}

function rollingRange(months) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - months + 1, 1);
  const end   = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return { from: iso(start), to: iso(end) };
}

/** N calendar days back from today, inclusive of today. Used by the
 *  1W quick-tab preset. */
function rollingDays(days) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  return { from: iso(start), to: iso(now) };
}

/** N calendar years back from today, end = today. Used by the
 *  5Y quick-tab preset. Rolling (not Jan-1 anchored) so the
 *  visible window always ends "now" rather than at year-end. */
function rollingYears(years) {
  const now = new Date();
  const start = new Date(now.getFullYear() - years + 1, 0, 1);
  return { from: iso(start), to: iso(now) };
}

function yearRange(yearsAgo) {
  const now = new Date();
  const y = now.getFullYear() - yearsAgo;
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}

function iso(d) {
  return d.toISOString().slice(0, 10);
}

/**
 * Parse a date range from URL query.
 *
 * Rule: explicit `from` + `to` always win over the preset (the preset is just
 * a shortcut for setting the dates). This way, typing custom dates and hitting
 * Apply (or auto-submitting on change) actually applies those dates instead of
 * the preset getting silently picked.
 *
 * @param {object} query        - req.query
 * @param {object} [dataBounds] - { minDate, maxDate } from the transactions table
 * @param {Function} [t]        - i18n function, used to resolve the human-
 *                                 readable preset label. When omitted, English
 *                                 labels are returned (back-compat for the
 *                                 unit tests that pre-date i18n).
 * @returns {{ from: string, to: string, preset: string, label: string }}
 */
export function parseRange(query = {}, dataBounds = null, t = null) {
  const _t = t || ((k) => ({
    'daterange.custom':        'Custom range',
    'daterange.this_month':    'This month',
    'daterange.last_month':    'Last month',
    'daterange.last_3_months': 'Last 3 months',
    'daterange.last_6_months': 'Last 6 months',
    'daterange.last_12_months':'Last 12 months',
    'daterange.ytd':           'Year to date',
    'daterange.last_year':     'Last year',
    'daterange.all_time':      'All time',
    'daterange.1w':            '1W',
    'daterange.1m':            '1M',
    'daterange.1y':            '1Y',
    'daterange.5y':            '5Y',
  }[k] || k));
  let preset = (query.preset || '').toString();
  let from = (query.from || '').toString();
  let to = (query.to || '').toString();

  // Normalize any timestamp suffix (e.g. legacy 'YYYY-MM-DDTHH:mm:ss.sssZ')
  // down to plain 'YYYY-MM-DD' so it round-trips through <input type="date">
  // and displays consistently in the "Showing: …" line.
  from = normalizeDate(from);
  to   = normalizeDate(to);

  const hasCustom = isValidDate(from) && isValidDate(to);

  if (hasCustom) {
    if (from > to) [from, to] = [to, from];
    // User-supplied dates win; the dropdown is just a shortcut.
    preset = '';
  } else if (preset === 'all-time') {
    if (dataBounds && dataBounds.minDate && dataBounds.maxDate) {
      from = dataBounds.minDate.slice(0, 10);
      to   = dataBounds.maxDate.slice(0, 10);
    } else {
      // No data yet — fall back to current year
      const y = new Date().getFullYear();
      from = `${y}-01-01`;
      to   = `${y}-12-31`;
    }
  } else if (preset && PRESETS[preset]) {
    const r = PRESETS[preset]();
    from = r.from; to = r.to;
  } else {
    // No preset and no usable dates — fall back to a sensible default
    // and report the resolved preset so the dropdown can highlight it.
    const r = PRESETS['last-6-months']();
    from = r.from; to = r.to;
    preset = 'last-6-months';
    if (from > to) [from, to] = [to, from];
  }

  return {
    from, to, preset,
    custom: hasCustom,
    label: prettyLabel(preset, from, to, hasCustom, _t),
  };
}

function isValidDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s);
}

/** Strip a trailing time component, if any, so we always return YYYY-MM-DD. */
function normalizeDate(s) {
  if (typeof s !== 'string' || s.length < 10) return '';
  return s.slice(0, 10);
}

function prettyLabel(preset, from, to, custom, t) {
  // If the user explicitly typed dates, label them as a custom range
  // regardless of the dropdown value.
  if (custom) return t('daterange.custom');
  if (preset && PRESETS[preset]) {
    return t('daterange.' + preset.replace(/-/g, '_'));
  }
  return `${from} → ${to}`;
}

/** List of preset options for the picker. The second element is the
 *  i18n key resolved at render time by the template (using t()), not
 *  the English label directly — that way the dropdown shows the
 *  user's language. Keys live in the `daterange.*` namespace. */
export const PRESET_OPTIONS = [
  ['this-month',     'daterange.this_month'],
  ['last-month',     'daterange.last_month'],
  ['last-3-months',  'daterange.last_3_months'],
  ['last-6-months',  'daterange.last_6_months'],
  ['last-12-months', 'daterange.last_12_months'],
  ['ytd',            'daterange.ytd'],
  ['last-year',      'daterange.last_year'],
  ['all-time',       'daterange.all_time'],
  ['1w',             'daterange.1w'],
  ['1m',             'daterange.1m'],
  ['1y',             'daterange.1y'],
  ['5y',             'daterange.5y'],
];

/** Quick-tab presets shown above the dashboard charts (Trading 212-style).
 *  These are the short "1W / 1M / 1Y / 5Y / MAX" buttons; the
 *  labels are kept short by design. The dashboard renders them as
 *  a single <a> row and marks the active one with `.is-active`. */
export const QUICK_TAB_PRESETS = ['1w', '1m', 'last-3-months', '1y', '5y', 'all-time'];

/** Return the list of months (YYYY-MM) between from and to (inclusive). */
export function monthsBetween(from, to) {
  const a = new Date(from);
  const b = new Date(to);
  const out = [];
  const cur = new Date(a.getFullYear(), a.getMonth(), 1);
  const end = new Date(b.getFullYear(), b.getMonth(), 1);
  while (cur <= end) {
    out.push({
      key: cur.toISOString().slice(0, 7),         // "2026-06"
      label: cur.toLocaleString('en-US', { month: 'short' }) +
             (cur.getFullYear() !== new Date().getFullYear() ? ` ${String(cur.getFullYear()).slice(2)}` : ''),
      start: cur.toISOString().slice(0, 10),
      end:   new Date(cur.getFullYear(), cur.getMonth() + 1, 1).toISOString().slice(0, 10),
    });
    cur.setMonth(cur.getMonth() + 1);
  }
  return out;
}

/** List of years (calendar years) that have at least one txn in the range. */
export function yearsBetween(from, to) {
  const a = new Date(from).getFullYear();
  const b = new Date(to).getFullYear();
  const out = [];
  for (let y = a; y <= b; y++) out.push(y);
  return out;
}

/**
 * Return the list of periods between `from` and `to` (inclusive) at the
 * requested granularity: 'day' | 'week' | 'month' | 'year'.
 *
 * Each period is { key, label, start, endInclusive, endExclusive }.
 *   - start: first day of the period (YYYY-MM-DD)
 *   - endInclusive: last day of the period (YYYY-MM-DD)
 *   - endExclusive: first day AFTER the period (YYYY-MM-DD), useful for
 *     SQL string compares where we want transactions inside the period.
 *
 * Weeks start on Monday (ISO 8601). Keys are stable ids ('2026-W23',
 * '2026-06', '2026', '2026-06-07') so URLs and links can survive reloads.
 *
 * To prevent an absurdly large table when the user picks 'day' over a
 * multi-year range, we cap the number of periods at `maxPeriods` and
 * silently truncate. The caller is expected to surface a warning.
 */
export function periodsBetween(from, to, granularity = 'month', maxPeriods = 366) {
  const a = new Date(from);
  const b = new Date(to);
  if (isNaN(a) || isNaN(b) || a > b) return [];
  const out = [];
  const cur = new Date(a);
  cur.setUTCHours(0, 0, 0, 0);
  const end = new Date(b);
  end.setUTCHours(0, 0, 0, 0);

  if (granularity === 'day') {
    while (cur <= end) {
      const iso = cur.toISOString().slice(0, 10);
      out.push({
        key: iso,
        label: iso,
        start: iso,
        endInclusive: iso,
        endExclusive: nextDay(cur),
      });
      cur.setUTCDate(cur.getUTCDate() + 1);
      if (out.length >= maxPeriods) break;
    }
  } else if (granularity === 'week') {
    // Step back to the Monday of this week
    const dow = (cur.getUTCDay() + 6) % 7;     // 0=Mon ... 6=Sun
    cur.setUTCDate(cur.getUTCDate() - dow);
    while (cur <= end) {
      const weekStart = new Date(cur);
      const weekEnd   = new Date(cur);
      weekEnd.setUTCDate(weekEnd.getUTCDate() + 6);
      const endIso = weekEnd.toISOString().slice(0, 10);
      // ISO week number
      const { y, w } = isoWeek(weekStart);
      const yearTag = y !== weekStart.getUTCFullYear() ? `${y}-` : '';
      out.push({
        key: `${y}-W${String(w).padStart(2, '0')}`,
        label: `W${w} · ${weekStart.toISOString().slice(0, 10)}`,
        start: weekStart.toISOString().slice(0, 10),
        endInclusive: endIso,
        endExclusive: nextDay(new Date(weekEnd)),
      });
      cur.setUTCDate(cur.getUTCDate() + 7);
      if (out.length >= maxPeriods) break;
    }
  } else if (granularity === 'year') {
    const y0 = cur.getUTCFullYear();
    const y1 = end.getUTCFullYear();
    for (let y = y0; y <= y1; y++) {
      out.push({
        key: String(y),
        label: String(y),
        start: `${y}-01-01`,
        endInclusive: `${y}-12-31`,
        endExclusive: `${y + 1}-01-01`,
      });
      if (out.length >= maxPeriods) break;
    }
  } else {
    // 'month' (default)
    const m0 = new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth(), 1));
    const m1 = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
    const c = new Date(m0);
    while (c <= m1) {
      const y = c.getUTCFullYear();
      const m = c.getUTCMonth();
      const key = `${y}-${String(m + 1).padStart(2, '0')}`;
      const label = c.toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
      out.push({
        key,
        label,
        start: `${y}-${String(m + 1).padStart(2, '0')}-01`,
        endInclusive: new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10), // last day of month
        endExclusive: `${y}-${String(m + 2).padStart(2, '0')}-01`.replace(/^(\d{4})-(\d{2})/, (m, y, mm) => {
          if (mm === '13') return `${parseInt(y) + 1}-01`;
          return `${y}-${mm}`;
        }),
      });
      c.setUTCMonth(c.getUTCMonth() + 1);
      if (out.length >= maxPeriods) break;
    }
  }
  return out;
}

function nextDay(d) {
  const n = new Date(d);
  n.setUTCDate(n.getUTCDate() + 1);
  return n.toISOString().slice(0, 10);
}

/** ISO 8601 week number for a UTC date. */
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  // Thursday of this week decides the year
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t - yearStart) / 86400000 + 1) / 7);
  return { y: t.getUTCFullYear(), w: week };
}

