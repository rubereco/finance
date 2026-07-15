// lib/parsers/tradeRepublic.js
// Trade Republic CSV export (comma-separated).
// Schema header (24 columns): datetime,date,account_type,category,type,asset_class,
//   name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,
//   fx_rate,description,transaction_id,counterparty_name,counterparty_iban,
//   payment_reference,mcc_code
//
// We ingest BOTH:
//   - CASH rows (transfers, card payments, interest) — money moving in/out of the cash pocket
//   - TRADING rows (BUY/SELL) — investment purchases, cost basis = amount + abs(fee) + abs(tax)

import { toMinor } from '../money.js';

const CASH_CATEGORY = 'CASH';
const TRADING_CATEGORY = 'TRADING';

function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
      } else field += c;
    }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

export function detect(text) {
  // Headers may be quoted ("datetime","date",...) or bare (datetime,date,...).
  // Match either: "datetime","date","account_type","category","type",
  //            or: datetime,date,account_type,category,type,
  const head = text.slice(0, 200).replace(/^﻿/, '');
  return (
    head.startsWith('datetime,date,account_type,category,type,') ||
    head.startsWith('"datetime","date","account_type","category","type",')
  );
}

export function parse(text) {
  const rows = parseCSV(text);
  if (rows.length === 0) return [];
  const headers = rows[0];
  const data = rows.slice(1).map(r => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])));

  const out = [];
  for (const r of data) {
    if (r.category === CASH_CATEGORY) {
      const amount = parseFloat(r.amount);
      if (!Number.isFinite(amount)) continue;
      if (r.currency && r.currency !== 'EUR') {
        // FX card transactions: amount is already in EUR (TR converts at fx_rate).
        // We keep the original_amount/original_currency in the description for the record.
      }
      // TR interest payments and other CASH rows can carry a `tax` column
      // (e.g. capital-gains withholding on savings-plan interest). The tax
      // is reported as a negative number and reduces the cash credited to
      // the account. We net it here so the cash position stays accurate.
      const tax = parseFloat(r.tax);
      const taxAbs = Number.isFinite(tax) ? Math.abs(tax) : 0;
      const netAmount = amount - taxAbs;   // taxAbs is always non-negative
      out.push({
        external_id:   r.transaction_id || null,
        occurred_at:   r.datetime || `${r.date}T00:00:00Z`,
        // toMinor (not Math.round(* 100)) — half-cent rounding survives IEEE 754.
        amount_cents:  toMinor(netAmount),
        currency:      r.currency || 'EUR',
        kind:          r.type,                            // TRANSFER_INSTANT_INBOUND, CARD_TRANSACTION, ...
        description:   (r.name || r.counterparty_name || r.description || '').trim(),
        raw:           r,
      });
    } else if (r.category === TRADING_CATEGORY) {
      // Investment BUY / SELL.
      // amount in the CSV is the trade value (negative for buy, positive for sell).
      // fee and tax are negative numbers (charges); we add their abs to the cost basis.
      const amount = parseFloat(r.amount);
      if (!Number.isFinite(amount)) continue;
      const fee = Math.abs(parseFloat(r.fee) || 0);
      const tax = Math.abs(parseFloat(r.tax) || 0);
      // Cost basis: how much cash left the account for this trade.
      // For BUY: amount is negative; cost = abs(amount) + fee + tax (always positive out).
      // For SELL: amount is positive; cash returned = amount - fee - tax (positive in).
      // toMinor (not Math.round(* 100)) — half-cent rounding survives IEEE 754.
      let cashCents;
      if (amount < 0) {
        cashCents = -toMinor(Math.abs(amount) + fee + tax);
      } else {
        cashCents =  toMinor(amount - fee - tax);
      }
      // Human-readable description: "BUY FTSE All-World USD (Acc) (IE00BK5BQT80) × 0.523456"
      const shares = parseFloat(r.shares) || 0;
      const sym = (r.symbol || '').trim();
      const name = (r.name || '').trim();
      const sharesStr = shares ? ` × ${shares}` : '';
      const desc = `${r.type === 'BUY' ? 'Buy' : 'Sell'} ${name}${sym ? ' (' + sym + ')' : ''}${sharesStr}`.trim();
      out.push({
        external_id:   r.transaction_id || null,
        occurred_at:   r.datetime || `${r.date}T00:00:00Z`,
        amount_cents:  cashCents,
        currency:      r.currency || 'EUR',
        kind:          r.type,                            // 'BUY' or 'SELL'
        description:   desc,
        raw:           r,
      });
    }
    // Other categories (e.g. taxes outside TRADING) are ignored for now.
  }
  return out;
}
