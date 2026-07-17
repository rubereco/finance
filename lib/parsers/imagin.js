// lib/parsers/imagin.js
// Imagin (CaixaBank neobank) CSV export.
// Header preamble:
//   IBAN;Saldo disponible;Període
//   ES7021000125740200663041;0,00;04/06/2023 - 04/06/2026
//   Concepte;Data;Import;Saldo disponible
// Then data rows: "MERCADONA;29/05/2026;-489,42EUR;0,00EUR"
//
// Spanish conventions:
//   - Decimal separator: comma
//   - Date format: dd/mm/yyyy
//   - Amount suffix: "EUR" (no space)

import { parseImaginAmount } from '../money.js';

function parseDelim(text, delim) {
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
  // The IBAN line is distinctive
  return /^IBAN;Saldo disponible;Període/m.test(text) || /^ES\d{2}.*;[\d,]+;\d{2}\/\d{2}\/\d{4}/m.test(text);
}

export function parse(text) {
  // Find the row index where the "Concepte" header starts
  const lines = text.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('Concepte;')) { start = i + 1; break; }
  }
  if (start === -1) {
    // Fallback: assume first line is header
    start = 1;
  }
  const dataPart = lines.slice(start).join('\n');
  const rows = parseDelim(dataPart, ';');

  const out = [];
  let lineNo = 0;
  for (const r of rows) {
    const concept = (r[0] || '').trim();
    const dateStr = (r[1] || '').trim();
    const importField = (r[2] || '').trim();
    if (!concept || !dateStr || !importField) continue;

    const cents = parseImaginAmount(importField);
    if (cents == null) continue;

    // dd/mm/yyyy → yyyy-mm-dd
    const m = dateStr.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!m) continue;
    const isoDate = `${m[3]}-${m[2]}-${m[1]}`;

    // Imagin doesn't expose a per-transaction id, but the bank occasionally
    // exports several BIZUM_REBUT (or other) rows with identical
    // (date, amount, concept). The (source_id, occurred_at, amount_cents,
    // description_clean) fallback unique index would collapse those into
    // a single row, losing real data. We synthesize a stable id from the
    // line number so every row in a CSV gets a unique key, and a re-import
    // of the same file is a clean no-op.
    lineNo++;
    out.push({
      external_id:   `imagin#${isoDate}#${cents}#${lineNo}`,
      occurred_at:   `${isoDate}T00:00:00Z`,
      amount_cents:  cents,
      currency:      'EUR',
      kind:          classifyKind(concept),
      description:   concept,
      raw:           r,
    });
  }
  return out;
}

/** Map raw concept → machine kind. The category is decided later by rules. */
export function classifyKind(concept) {
  // The card-import enrichment path (lib/parsers/imagin.js#enrichCards,
  // app/routes/import_routes.js) can pass an empty concept when the
  // original row had a blank Concepte column. Treat that as "unknown
  // kind" rather than throwing — the caller falls back to whatever
  // kind the original row already had.
  if (concept == null) return 'OTHER';
  const c = concept.toUpperCase().trim();
  if (c === 'NOMINA (TRF)') return 'PAYROLL';
  if (c === 'TRANSF AL SEU FAVOR') return 'TRANSFER_IN';
  if (c === 'CANVI BANC' || c === 'CANVI BANC '.trim()) return 'TRANSFER_OUT';
  if (c.startsWith('BIZUM ENVIAT')) return 'BIZUM_SENT';
  if (c.startsWith('BIZUM REBUT'))  return 'BIZUM_RECEIVED';
  if (c.startsWith('COMPRA AMB TARGETA')) return 'CARD_PAYMENT';
  if (c.startsWith('DEVOLUCIO COMPRA'))   return 'CARD_REFUND';
  if (c.startsWith('INVEST') || c.startsWith('INVERS')) return 'INVESTMENT';
  return 'OTHER';
}
