// lib/money.js
// All money is stored as INTEGER minor units (cents). 1 EUR = 100.

// ---------------------------------------------------------------------------
// Internal helpers (not exported)
// ---------------------------------------------------------------------------

/** Round a major-unit number to integer cents with HALF-UP rounding
 *  that survives IEEE 754 imprecision.
 *
 *  Why not `Math.round(major * 100)`? `1.005 * 100` evaluates to
 *  100.49999… in IEEE 754, so Math.round drops to 100 instead of
 *  banking up to 101. Same for 1.015, 1.025, 1.045, 1.055, … — a
 *  ~25% silent loss of 1 cent at every `.x05` boundary.
 *
 *  Strategy: stringify the number, take the first 2 fractional digits
 *  as the cents, and use the 3rd digit to decide whether to round up.
 *  V8's `String(n)` returns the shortest round-trippable form, so
 *  `1.005` (stored as 1.00499…) still prints as "1.005" and we get
 *  the right answer. Works for any number that `String(n)` can
 *  represent (which covers the entire integer-cent universe).
 *
 *  Returns 0 for NaN/Infinity — callers handle null upstream. */
function roundToCents(major) {
  if (!Number.isFinite(major)) return 0;
  const sign = major < 0 ? -1 : 1;
  const abs = Math.abs(major);
  // Defensive: scientific notation (e.g. 1e-7) would need a different
  // path, but the UI never produces amounts that small. Fall back to
  // the legacy Math.round and accept the 1-cent risk on those rare
  // values.
  const s = String(abs);
  if (s.indexOf('e') >= 0 || s.indexOf('E') >= 0) {
    return Math.round(major * 100);
  }
  const m = s.match(/^(\d+)(?:\.(\d+))?$/);
  if (!m) return Math.round(major * 100);
  const whole = parseInt(m[1], 10);
  const frac = m[2] || '';
  if (frac.length <= 2) {
    // Up to 2 decimal places: no rounding needed, just zero-pad.
    const cents = parseInt(frac.padEnd(2, '0'), 10) || 0;
    return sign * (whole * 100 + cents);
  }
  // 3+ decimal places: half-up using the 3rd digit.
  const first2 = parseInt(frac.slice(0, 2), 10);
  const third = parseInt(frac[2], 10);
  let cents = first2 + (third >= 5 ? 1 : 0);
  if (cents >= 100) {
    // Carry: 1.999 → 200 cents → 1 unit + 0 cents, but 200 represents
    // 2.00, so the whole part needs +1.
    return sign * ((whole + 1) * 100);
  }
  return sign * (whole * 100 + cents);
}

/** Parse a numeric string in either EU or US convention.
 *
 *  EU: "1,50" / "1.500,99" / "1.500"     (dot=thousands, comma=decimal)
 *  US: "1.50" / "1,500.99" / "1,500"     (comma=thousands, dot=decimal)
 *  Plain: "1500" / "-80"                  (no separator = integer)
 *
 *  Heuristic (the standard one used by most locale-blind parsers):
 *    - If BOTH . and , are present, the rightmost one is the decimal
 *      separator. The other is the thousands separator.
 *    - If ONLY one is present, count the digits after it:
 *        - Exactly 3 → thousands separator (matches "1.500" = 1500)
 *        - 1 or 2  → decimal separator (matches "1.50" = 1.50)
 *
 *  Returns NaN if the string isn't a recognizable number. The caller
 *  is responsible for the null/NaN guard. */
function parseAmountString(s) {
  if (s == null) return NaN;
  s = String(s).trim();
  if (s === '') return NaN;
  const hasDot = s.indexOf('.') !== -1;
  const hasComma = s.indexOf(',') !== -1;
  if (hasDot && hasComma) {
    // Rightmost separator is the decimal point.
    if (s.lastIndexOf('.') > s.lastIndexOf(',')) {
      return parseFloat(s.replace(/,/g, ''));
    }
    return parseFloat(s.replace(/\./g, '').replace(',', '.'));
  }
  // Only one separator (or none).
  const sep = hasDot ? '.' : ',';
  const lastSep = s.lastIndexOf(sep);
  const before = s.slice(0, lastSep);
  const after  = s.slice(lastSep + 1);
  // 3 digits after a single separator is overwhelmingly likely to be
  // a thousands grouping (matches both EU and US banking convention).
  // 1–2 digits is a decimal. 0 or 4+ digits is treated as decimal
  // (defensive: nobody writes 4-decimal-place amounts; we'd rather
  // over-trust the parser than mis-parse 1.2345 as 12345).
  if (/^\d{3}$/.test(after) && /^\d+$/.test(before)) {
    return parseFloat(s.replace(new RegExp('\\' + sep, 'g'), ''));
  }
  if (sep === ',') return parseFloat(s.replace(',', '.'));
  return parseFloat(s);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Convert a major-unit value (or its string representation) to
 *  integer minor units (cents).
 *
 *  Accepts:
 *    - number:  1.5  → 150,   1.005 → 101 (half-up, IEEE-754 safe)
 *    - string EU: "1,50" / "1.500,99" / "1.500"   → 150 / 150099 / 150000
 *    - string US: "1.50" / "1,500.99" / "1,500"   → 150 / 150099 / 150000
 *    - string plain: "1500" / "-80"               → 150000 / -8000
 *    - null / undefined / ""                       → 0
 *    - NaN / Infinity                              → 0
 *
 *  The locale-blind string parse fixes the 2026-06-11 regression
 *  where "1.50" (a US decimal) was treated as 15000 cents. */
export function toMinor(major, currency = 'EUR') {
  if (major == null) return 0;
  if (typeof major === 'string') {
    major = parseAmountString(major);
  }
  if (!Number.isFinite(major)) return 0;
  return roundToCents(major);
}

export function toMajor(minor, currency = 'EUR') {
  if (minor == null) return 0;
  return Number(minor) / 100;
}

export function formatMoney(minor, currency = 'EUR', { signed = false } = {}) {
  const cur = (currency || 'EUR').toUpperCase();
  const symbol = cur === 'EUR' ? '€' : cur + ' ';
  // NaN / Infinity guard. Without this, a broken upstream
  // calculation (1/0, log(-1), corrupt amount_cents) would render
  // "€NaN" or "€NaNB" in a KPI tile — looking like a real number
  // and silently misleading the user. "€—" stands out as a
  // placeholder. We deliberately do NOT catch null/undefined here:
  // the legacy behavior was to render them as "€0.00", and a
  // dashboard that explicitly passes null (e.g. a missing KPI) is
  // already opting into "0" semantics, so we honour that.
  if (typeof minor === 'number' && !Number.isFinite(minor)) {
    return cur === 'EUR' ? '€—' : cur + ' —';
  }
  const major = toMajor(minor, cur);
  const abs = Math.abs(major);
  const formatted = abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (!signed) return `${symbol}${formatted}`;
  if (major > 0) return `+${symbol}${formatted}`;
  if (major < 0) return `-${symbol}${formatted}`;
  return `${symbol}0.00`;
}

/** Compact format for narrow UI (mobile KPI tiles, sidebars).
 *  Below €1,000 → full `formatMoney`. From €1,000 → k / M / B suffix,
 *  rounding to one decimal in the small range and to whole units
 *  once the number is large enough that the decimal is noise.
 *  Examples:  12_340 → "€12.34"  ·  123_456 → "€1.2k"  ·
 *  1_234_567 → "€12k"  ·  123_456_789 → "€1.2M"  ·
 *  1_234_567_890_000 → "€1.2B"  ·  -1_234_567 → "-€12k"
 *  Sign handling matches formatMoney(signed): negative numbers
 *  get a leading minus, positive numbers are unsigned.
 *  NaN / Infinity → "€—" (same placeholder as formatMoney);
 *  null/undefined keep the legacy "€0.00" semantics from formatMoney. */
export function formatCompact(minor, currency = 'EUR') {
  const cur = (currency || 'EUR').toUpperCase();
  const symbol = cur === 'EUR' ? '€' : cur + ' ';
  // NaN / Infinity guard. See formatMoney for the rationale.
  if (typeof minor === 'number' && !Number.isFinite(minor)) {
    return cur === 'EUR' ? '€—' : cur + ' —';
  }
  // From here, treat null/undefined the same as 0 (legacy behavior).
  const cents = minor == null ? 0 : Math.abs(minor);
  // Below €1,000 (100_000 cents) the full "€12.34" form is
  // short enough to fit in a KPI tile; no abbreviation needed.
  if (cents < 100_000) return formatMoney(minor, cur);
  const sign = (typeof minor === 'number' && minor < 0) ? '-' : '';
  const absMajor = toMajor(cents, cur);
  // k range: €1k..€999_499.99 (anything closer to 1M rolls over
  // to the M form rather than rendering as the awkward "1000k").
  if (absMajor < 999_500) {
    const kVal = absMajor / 1_000;
    // 1.0..9.9k: one decimal is meaningful (1.2k vs 1.9k are different).
    // Cutoff at 9.95 (not 10) so a value like 9_999.99 (kVal ≈ 9.999)
    // renders as "10k" instead of the awkward "10.0k" you'd get from
    // toFixed(1) rounding up.
    if (kVal < 9.95) return `${sign}${symbol}${kVal.toFixed(1)}k`;
    // 10k..999k: drop the decimal — "12k" is shorter and the
    // difference between 12.3k and 12.7k doesn't earn the space.
    return `${sign}${symbol}${Math.round(kVal)}k`;
  }
  // M range: €1M..€999_499_999.99 (rolls over to B at the boundary,
  // matching the k→M rollover above).
  if (absMajor < 999_500_000) {
    const mVal = absMajor / 1_000_000;
    if (mVal < 9.95) return `${sign}${symbol}${mVal.toFixed(1)}M`;
    return `${sign}${symbol}${Math.round(mVal)}M`;
  }
  // B range
  const bVal = absMajor / 1_000_000_000;
  if (bVal < 9.95) return `${sign}${symbol}${bVal.toFixed(1)}B`;
  return `${sign}${symbol}${Math.round(bVal)}B`;
}

/** Parse a bank amount string. Originally written for the Imagin bank
 *  CSV (EU format: dots=thousands, commas=decimal), but now uses the
 *  same locale-blind parser as toMinor — handles both EU and US.
 *
 *  Examples:
 *    "100,00EUR"      → 10000      (EU decimal)
 *    "-80,00EUR"      → -8000
 *    "1.234,56EUR"    → 123456     (EU thousands+decimal)
 *    "1,234.56EUR"    → 123456     (US thousands+decimal)
 *    "0" / "0EUR"     → 0
 *    null/undefined   → null
 *    "abc"            → null       (unparseable)
 *    "€0"             → null       (currency symbol not allowed; we
 *                                   only accept the ISO code suffix)
 *    "+0,00EUR"       → null       (no leading +)
 *
 *  Rejecting the leading + and the € prefix is intentional: the
 *  function is fed exact strings from CSV rows and we want any
 *  deviation from a clean number to surface as null rather than be
 *  silently reinterpreted. */
export function parseImaginAmount(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  // Disallow leading + (signed amounts in CSVs always use plain "-"
  // for negatives). Also disallow the € symbol — the CSV uses
  // "EUR" / "USD" / "GBP" as a suffix, not the symbol.
  if (s.startsWith('+') || s.indexOf('€') >= 0) return null;
  const m = s.match(/^(-?)([\d.,]+)\s*(EUR|USD|GBP)?$/i);
  if (!m) return null;
  // Reject explicit "no digits" cases like "EUR" alone (no match
  // anyway) or "." / "," (no match either, since [\\d.,]+ requires
  // at least one char that is digit, ., or ,).
  const digits = m[2];
  if (!/\d/.test(digits)) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const num = parseAmountString(digits);
  if (!Number.isFinite(num)) return null;
  return roundToCents(sign * num);
}
