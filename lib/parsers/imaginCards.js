// lib/parsers/imaginCards.js
// Imagin card-only movements CSV export. This export gives the real merchant
// names for card payments, which the main Imagin CSV replaces with the generic
// "COMPRA AMB TARGETA" label.
//
// Header: Concepte;Targeta;Data;Import
// Then rows: "ALIEXPRESS.COM;*9515;16/05/2026;-21,18EUR"
//
// We always return kind='CARD_PAYMENT' (or 'CARD_REFUND' for positive amounts)
// so the categorization rules can map merchants to the right category.

import { parseImaginAmount } from '../money.js';

function parseDelim(text, delim) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && c === text[i + 1]) { field += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === delim) { row.push(field); field = ''; }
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
  // The Imagin card export has a 4-column header with the card last-4 prefix.
  return /^Concepte;Targeta;Data;Import/m.test(text);
}

export function parse(text) {
  const lines = text.split(/\r?\n/);
  // Header row: Concepte;Targeta;Data;Import
  const dataPart = lines.slice(1).join('\n');
  const rows = parseDelim(dataPart, ';');

  const out = [];
  for (const r of rows) {
    const concept = (r[0] || '').trim();
    const card    = (r[1] || '').trim();
    const dateStr = (r[2] || '').trim();
    const amountField = (r[3] || '').trim();
    if (!concept || !dateStr || !amountField) continue;

    const cents = parseImaginAmount(amountField);
    if (cents == null) continue;

    // dd/mm/yyyy → yyyy-mm-dd
    const m = dateStr.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!m) continue;
    const isoDate = `${m[3]}-${m[2]}-${m[1]}`;

    out.push({
      external_id:   null,
      occurred_at:   `${isoDate}T00:00:00Z`,
      amount_cents:  cents,
      currency:      'EUR',
      kind:          cents >= 0 ? 'CARD_REFUND' : 'CARD_PAYMENT',
      description:   concept,
      card:          card,
      raw:           r,
    });
  }
  return out;
}
