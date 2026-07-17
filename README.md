# Aimless Finance — Phase 1: Cash Flow & Categorization

Self-hosted, single-user web app to track **income and expenses** from your
bank/broker CSV exports. Categorizes transactions automatically with
editable rules. Built as a **modular foundation**: Phase 2 (investment
portfolio) hooks into the same DB later.

## Features (Phase 1)

- **CSV import** from Trade Republic and Imagin (CaixaBank neobank), with
  automatic format detection and idempotent dedup.
- **Auto-categorization** by machine kind (`BIZUM_SENT`, `CARD_TRANSACTION`,
  …) and merchant description patterns (`SHELL`, `MERCADONA`, …).
- **Manual override** of category per transaction or per merchant.
- **Edit rules** in the UI; re-apply to all uncategorized transactions.
- **Dashboard** with monthly income/expense bar chart and category pie.
- **All-EUR**, no multi-currency complexity.
- **Secure by default**: bcrypt(12) passwords, opaque session tokens,
  CSRF double-submit, httpOnly + SameSite=Lax cookies.

## Stack

- Node 24 + Fastify 5
- better-sqlite3 (single file DB, easy backup)
- ESM modules
- Chart.js (CDN, no build step)
- Server-rendered HTML with a tiny in-process template engine

## Quick start (local)

```bash
cd aimless/finance
npm install
node scripts/migrate.js           # create DB schema
node scripts/seed.js              # categories + initial rules
node scripts/create-user.js you yourpassword
node scripts/import.js /path/to/trade-republic.csv
node scripts/import.js /path/to/imagin.csv
npm start                         # http://127.0.0.1:4173
```

## Quick start (Docker)

Add the service fragment in `docker-compose.fragment.yml` to your existing
`docker-compose.yml`. Then:

```bash
docker compose build finance
docker compose up -d finance
docker compose exec finance node scripts/create-user.js you yourpassword
# Visit http://127.0.0.1:4174
```

## Web UI

| Route | What |
|---|---|
| `/` | Dashboard (KPIs, 6-month chart, category pie, recent transactions) |
| `/transactions` | Filterable list, edit categories inline |
| `/transactions/:id` | Edit one transaction (incl. "apply to all from this merchant") |
| `/rules` | List/create/toggle/delete categorization rules |
| `/merchants` | Map merchant names to categories |
| `/import` | Upload a CSV, see last imports |

## Categorization model

When a transaction is imported, in order:

1. **Merchant lookup**: if `merchants.name = upper(trim(description))` exists
   and has a category, use that.
2. **Rules** in priority order (highest first). Each rule matches on
   `description` or `kind`, by `equals`/`starts_with`/`contains`/`regex`.
3. **Uncategorized** (null). You fix these in the UI.

User-set categories are **never overwritten** by rules on re-categorize.
Merchants always win over rules (you explicitly chose that vendor's
category, so it's authoritative).

## Source CSV formats

- **Trade Republic**: comma-separated, 24 columns. Only `category=CASH`
  rows are imported. The `TRADING` (buy/sell) rows are Phase 2 territory.
- **Imagin**: semicolon-separated, Spanish (comma decimal, dd/mm/yyyy
  dates, "EUR" suffix). Header preamble ignored.

## Tests

```bash
node scripts/test.js
# 21 pass, 0 fail
```

## Backup

The DB is a single file. Just copy it:

```bash
cp data/finance.db backup-$(date +%F).db
```

## Phase 2 (future)

- Parse `TRADING` rows for positions
- Add a `positions` table and `transactions` for buys/sells
- Fetch prices (Yahoo, Stooq, CoinGecko)
- Compute P/L, current value, equity curve
- The `transactions` table already exists; Phase 2 reuses it for trades
  (no schema migration needed)
