// scripts/seed.js
// Insert default categories + auto-categorization rules.
// Idempotent: safe to run multiple times.

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DB_PATH = process.env.DB_PATH || join(ROOT, 'data', 'finance.db');

const db = new Database(DB_PATH);
db.pragma('foreign_keys = ON');

const CATS = [
  // ─── EXPENSES ───
  { name: 'Gas stations',          type: 'expense', color: '#ff6b6b', icon: '⛽', sort: 10 },
  { name: 'Groceries',             type: 'expense', color: '#51cf66', icon: '🛒', sort: 20 },
  { name: 'Restaurants & bars',    type: 'expense', color: '#fab005', icon: '🍽️', sort: 30 },
  { name: 'Subscriptions & digital', type: 'expense', color: '#845ef7', icon: '📱', sort: 40 },
  { name: 'Personal care & services', type: 'expense', color: '#f783ac', icon: '💇', sort: 50 },
  { name: 'Clothing & shopping',   type: 'expense', color: '#ffa94d', icon: '👕', sort: 60 },
  { name: 'Transport & mobility',  type: 'expense', color: '#4dabf7', icon: '🚇', sort: 70 },
  { name: 'Entertainment',         type: 'expense', color: '#e64980', icon: '🎬', sort: 80 },
  { name: 'Transfers to people',   type: 'expense', color: '#868e96', icon: '👥', sort: 90 },
  { name: 'Transfers to accounts', type: 'expense', color: '#adb5bd', icon: '🏦', sort: 100 },
  { name: 'Investments',           type: 'expense', color: '#20c997', icon: '📈', sort: 110 },
  { name: 'Taxes & fees',          type: 'expense', color: '#fa5252', icon: '🧾', sort: 120 },
  { name: 'Other expense',         type: 'expense', color: '#ced4da', icon: '·',  sort: 999 },
  { name: 'Electronics & hardware', type: 'expense', color: '#22b8cf', icon: '🖥️', sort: 65 },
  { name: 'Vehicle & workshop',    type: 'expense', color: '#fd7e14', icon: '🔧', sort: 75 },
  // ─── INCOME ───
  { name: 'Payroll',               type: 'income',  color: '#37b24d', icon: '💼', sort: 10 },
  { name: 'Transfers from people', type: 'income',  color: '#74c0fc', icon: '👥', sort: 20 },
  { name: 'Transfers from accounts', type: 'income', color: '#adb5bd', icon: '🏦', sort: 30 },
  { name: 'Card refunds',          type: 'income',  color: '#94d82d', icon: '↩️', sort: 40 },
  { name: 'Bank interest',         type: 'income',  color: '#ffd43b', icon: '🏦', sort: 50 },
  { name: 'Other income',          type: 'income',  color: '#ced4da', icon: '·',  sort: 999 },
  // ─── UNCATEGORIZED (the placeholder) ───
  { name: 'Uncategorized',         type: 'expense', color: '#495057', icon: '?',  sort: 1000 },
];

const RULES = [
  // Income by machine kind
  { priority: 200, match_field: 'kind', match_type: 'equals',      match_pattern: 'PAYROLL',          cat: 'Payroll' },
  { priority: 200, match_field: 'kind', match_type: 'equals',      match_pattern: 'CARD_REFUND',      cat: 'Card refunds' },
  { priority: 200, match_field: 'kind', match_type: 'equals',      match_pattern: 'INTEREST_PAYMENT', cat: 'Bank interest' },
  // Bizum by kind (these are too numerous to merchant-map; treat as transfers)
  { priority: 180, match_field: 'kind', match_type: 'equals',      match_pattern: 'BIZUM_RECEIVED',  cat: 'Transfers from people' },
  { priority: 180, match_field: 'kind', match_type: 'equals',      match_pattern: 'BIZUM_SENT',      cat: 'Transfers to people' },
  { priority: 180, match_field: 'kind', match_type: 'equals',      match_pattern: 'TRANSFER_IN',     cat: 'Transfers from accounts' },
  { priority: 180, match_field: 'kind', match_type: 'equals',      match_pattern: 'TRANSFER_OUT',    cat: 'Transfers to accounts' },
  // Trade Republic transfer kinds
  { priority: 180, match_field: 'kind', match_type: 'equals',      match_pattern: 'TRANSFER_INSTANT_INBOUND',  cat: 'Transfers from accounts' },
  { priority: 180, match_field: 'kind', match_type: 'equals',      match_pattern: 'TRANSFER_INSTANT_OUTBOUND', cat: 'Transfers to accounts' },
  // CARD_TRANSACTION: leave uncategorized — user picks in UI. The description-based
  // rules above will catch most (SHELL, MERCADONA, etc.). Anything left → uncategorized
  // so the user can review.
  // Imagin: CARD_TRANSACTION_INTERNATIONAL on TR with non-EUR: also Card refund? No — card PAYMENT.
  // We'll let these fall to merchant rules below.

  // ─── Merchants by description prefix/contains ───
  // Gas stations
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'SHELL',         cat: 'Gas stations' },
  { priority: 150, match_field: 'description', match_type: 'starts_with', match_pattern: 'E.S.',       cat: 'Gas stations' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'CARBURANTS',    cat: 'Gas stations' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'PETROVALLES',   cat: 'Gas stations' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'MOEVE',         cat: 'Gas stations' },

  // Groceries
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'MERCADONA',     cat: 'Groceries' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'ALDI',          cat: 'Groceries' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'SUPERMERCAT',   cat: 'Groceries' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'LIDL',          cat: 'Groceries' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'CAPRABO',       cat: 'Groceries' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'VERITAS',       cat: 'Groceries' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'WELCOME SUPERMERC', cat: 'Groceries' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'CONDIS',        cat: 'Groceries' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'MILBANA',       cat: 'Groceries' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'COMERCIAL GRANOLL', cat: 'Groceries' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'CODERCH',       cat: 'Groceries' },  // building supplies? close enough for now
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'FORN DE SA PLACA', cat: 'Groceries' },

  // Restaurants & bars
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'BAR ',         cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'starts_with', match_pattern: 'BAR',       cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'SUSHI',        cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'PIZZA',        cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'BURGER',       cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'GOIKO',        cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'ASADO',        cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'LA PENULTIMA', cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'MAEWEST',      cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'JIRO',         cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'LORO',         cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'RACO DEL MAR', cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'SHISHA',       cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'KEBAB',        cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'HONEY KEBAB',  cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'ROMA BELLA',   cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'CAN PARRAL',   cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'CAN RAFEL',    cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'DEJAVU',       cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'GELATERIA',    cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'VIENA',        cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'Zettle_',      cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'CHAMPIONS',    cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'CARDE',        cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'TOMAQUETERIA', cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'PANIMALIS',    cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'SITO XURR',    cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'Discocil',     cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'AMA ESPECTACULOS', cat: 'Restaurants & bars' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'GLOVO',          cat: 'Restaurants & bars' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'FRANKFURT',     cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'CAN 60',         cat: 'Restaurants & bars' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'AIRBAR',         cat: 'Restaurants & bars' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'OCELL PUPUT',    cat: 'Restaurants & bars' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'CONSUM',    cat: 'Restaurants & bars' },

  // Subscriptions & digital
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'GOOGLE',         cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'SUPERCELL',      cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'TEBEX',          cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'HRKGAME',        cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'SKINPORT',       cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'EPIC GAMES',     cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'GAIJIN',         cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'ANTHROPIC',      cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'NANONOBLE',      cat: 'Subscriptions & digital' },  // OpenRouter? LLM API

  // Personal care & services
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'PELUKERIA',      cat: 'Personal care & services' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'PERRUQUERS',     cat: 'Personal care & services' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'ATELIER HAIR',   cat: 'Personal care & services' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'GERRY ST TROPEZ', cat: 'Personal care & services' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'FARMACIA',       cat: 'Personal care & services' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'SOLA Y ROURA',   cat: 'Personal care & services' },  // veterinaria? esthetic?
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'SOL I CERA',     cat: 'Personal care & services' },

  // Electronics & hardware (PCs, consoles, NAS, peripherals, etc.)
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'PCCOMPONENTES',  cat: 'Electronics & hardware' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'MEDIAMARKT',      cat: 'Electronics & hardware' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'APPLE',           cat: 'Electronics & hardware' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'NINTENDO',        cat: 'Electronics & hardware' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'PLAYSTATION',     cat: 'Electronics & hardware' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'XBOX',            cat: 'Electronics & hardware' },

  // Clothing & shopping
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'DECATHLON',      cat: 'Clothing & shopping' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'MOTOCARD',       cat: 'Clothing & shopping' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'BIKING POINT',   cat: 'Clothing & shopping' },  // bike shop, also has workshops but we'll catch those with the Vehicle & workshop rules below

  // Vehicle & workshop (motorcycle/bike/car repairs, ITV, parking, etc.)
  { priority: 200, match_field: 'description', match_type: 'contains', match_pattern: 'SERVIMOTO',      cat: 'Vehicle & workshop' },  // moto workshop in Cardedeu
  { priority: 200, match_field: 'description', match_type: 'contains', match_pattern: 'MOTOS GODOY',    cat: 'Vehicle & workshop' },  // moto workshop
  { priority: 200, match_field: 'description', match_type: 'contains', match_pattern: 'TALLER',         cat: 'Vehicle & workshop' },  // generic workshop
  { priority: 200, match_field: 'description', match_type: 'contains', match_pattern: 'REPARACIO',      cat: 'Vehicle & workshop' },  // reparació
  { priority: 200, match_field: 'description', match_type: 'contains', match_pattern: 'ITV',            cat: 'Vehicle & workshop' },  // vehicle inspection
  { priority: 200, match_field: 'description', match_type: 'contains', match_pattern: 'NEUMATIC',       cat: 'Vehicle & workshop' },  // tires
  { priority: 200, match_field: 'description', match_type: 'contains', match_pattern: 'PNEU',           cat: 'Vehicle & workshop' },  // tire (Catalan/French)
  { priority: 200, match_field: 'description', match_type: 'contains', match_pattern: 'MECANIC',        cat: 'Vehicle & workshop' },  // mechanic
  { priority: 200, match_field: 'description', match_type: 'contains', match_pattern: 'LAVADO COCHE',   cat: 'Vehicle & workshop' },  // car wash
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'AENA',           cat: 'Clothing & shopping' },  // airport

  // Transport & mobility
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'RENFE',          cat: 'Transport & mobility' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'METRO BARCELONA', cat: 'Transport & mobility' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'TUNELSPAN',      cat: 'Transport & mobility' },  // toll
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'P-APP',          cat: 'Transport & mobility' },  // parking app
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'ESTACIONAMENT',  cat: 'Transport & mobility' },  // BSM
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'PUMSA',          cat: 'Transport & mobility' },  // Mataró parking

  // Entertainment
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'OCINE',          cat: 'Entertainment' },  // cinema
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'RADIKAL',        cat: 'Entertainment' },  // music club
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'TCB 2025 GIRA',  cat: 'Entertainment' },  // concerts
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'BIG FUN',        cat: 'Entertainment' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'EVS. SING.',     cat: 'Entertainment' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'WOLF BARCELONA ',cat: 'Entertainment' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'FOURVENUES',     cat: 'Entertainment' },

  // Taxes & fees / admin
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'ATISAE',         cat: 'Taxes & fees' },  // ITV
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'TECNOCAMPUS',    cat: 'Taxes & fees' },  // university
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'FOTO GRUP',      cat: 'Taxes & fees' },  // official photos
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'LM LLISSA',      cat: 'Taxes & fees' },  // municipal?

  // Investments (machine kind already covers most)
  { priority: 200, match_field: 'kind', match_type: 'equals',      match_pattern: 'INVESTMENT',      cat: 'Investments' },
  // Trade Republic TRADING rows: BUY/SELL → Investments
  { priority: 200, match_field: 'kind', match_type: 'equals',      match_pattern: 'BUY',             cat: 'Investments' },
  { priority: 200, match_field: 'kind', match_type: 'equals',      match_pattern: 'SELL',            cat: 'Investments' },

  // Imagin "invest" / "inversio" / "inversion" rows are transfers to
  // Trade Republic (matching TR inbounds on the same day). They are NOT
  // investments themselves — the actual BUY happens in TR. Higher
  // priority than the generic INVESTMENT kind rule above.
  { priority: 250, match_field: 'description', match_type: 'equals', match_pattern: 'invest',         cat: 'Transfers to accounts' },
  { priority: 250, match_field: 'description', match_type: 'equals', match_pattern: 'inversio',       cat: 'Transfers to accounts' },
  { priority: 250, match_field: 'description', match_type: 'equals', match_pattern: 'inversion',      cat: 'Transfers to accounts' },

  // Default unknown card payments → "Other expense" (NOT Uncategorized)
  // Actually: leave uncategorized so the user can pick. We don't have a rule for that.
];

// Resolve the owner user — seed data goes to the user that owns
// pre-existing transactions (the original user). This way the legacy
// one-shot seed is safe in a multi-user world: it only touches the
// owner's account, never a freshly-registered user's account.
const OWNER = process.env.OWNER_USERNAME || 'ruben';
const ownerRow = db.prepare('SELECT id FROM users WHERE username = ?').get(OWNER);
if (!ownerRow) {
  console.error(`Owner user "${OWNER}" not found. The migration should have created them.`);
  process.exit(1);
}
const OWNER_ID = ownerRow.id;
console.log(`  Seeding default categories/rules for owner "${OWNER}" (id=${OWNER_ID})`);

// Idempotent guard: if this owner already has the baseline category
// "Gas stations" (the lowest-priority seed), assume the previous seed
// run completed and exit early. This makes the script safe to call
// on every container start.
const alreadySeeded = db.prepare(
  `SELECT 1 FROM categories WHERE user_id = ? AND name = 'Gas stations' LIMIT 1`
).get(OWNER_ID);
if (alreadySeeded) {
  console.log('  Owner already has seed categories, skipping.');
  db.close();
  process.exit(0);
}

const insertCat = db.prepare(`
  INSERT INTO categories (user_id, name, type, color, icon, sort_order)
  VALUES (@user_id, @name, @type, @color, @icon, @sort)
  ON CONFLICT (user_id, name, parent_id) DO UPDATE SET
    color = excluded.color,
    icon = excluded.icon,
    sort_order = excluded.sort_order
`);

// (UNIQUE (user_id, name, parent_id) is the v2 multi-user constraint)

const findCat = db.prepare(`SELECT id FROM categories WHERE user_id = ? AND name = ?`);

// In the rule-set world, rules belong to a `rule_set_id`. The owner
// gets a "My Rules" set on bootstrap (idempotent). We re-use it here
// and stamp new rules with that id, otherwise the UNIQUE constraint
// on (user_id, match_field, match_type, match_pattern, set_category_id,
// IFNULL(set_subcategory, '')) would create a new rule row with a
// NULL rule_set_id, which is allowed by the schema but orphaned.
let myRulesSetId = db.prepare(`
  SELECT id FROM rule_sets WHERE user_id = ? AND name = 'My Rules' AND is_system = 0
`).get(OWNER_ID);
if (!myRulesSetId) {
  const r = db.prepare(`
    INSERT INTO rule_sets (user_id, name, is_system) VALUES (?, 'My Rules', 0)
  `).run(OWNER_ID);
  myRulesSetId = { id: r.lastInsertRowid };
}

const insertRule = db.prepare(`
  INSERT INTO rules (user_id, rule_set_id, priority, match_field, match_type, match_pattern, set_category_id, set_subcategory, enabled)
  VALUES (@user_id, @rule_set_id, @priority, @match_field, @match_type, @match_pattern, @cat_id, NULL, 1)
  ON CONFLICT (user_id, rule_set_id, match_field, match_type, match_pattern, set_category_id, IFNULL(set_subcategory, '')) DO NOTHING
`);

const insertSource = db.prepare(`
  INSERT INTO sources (user_id, name, type, parser, starting_balance_cents)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (user_id, name) DO UPDATE SET
    parser = excluded.parser,
    starting_balance_cents = CASE
      WHEN sources.starting_balance_cents = 0 THEN excluded.starting_balance_cents
      ELSE sources.starting_balance_cents
    END
`);

const tx = db.transaction(() => {
  for (const c of CATS) insertCat.run({ user_id: OWNER_ID, ...c });
  for (const r of RULES) {
    const cat = findCat.get(OWNER_ID, r.cat);
    if (!cat) {
      console.warn('!! Rule refers to missing category:', r.cat, '→ skipping rule', r.match_pattern);
      continue;
    }
    insertRule.run({ user_id: OWNER_ID, rule_set_id: myRulesSetId.id, ...r, cat_id: cat.id });
  }
  // Sources. starting_balance_cents is the account's balance on/before
  // its first transaction. For Imagin, 19572 = €195.72 (back-calculated
  // from the 2023-06-05 statement). For TR, 0 (CSV only covers
  // 2026-04-15 onward and the cash pocket had 0 then). For Manual, 0.
  insertSource.run(OWNER_ID, 'Trade Republic', 'broker', 'tradeRepublic', 0);
  insertSource.run(OWNER_ID, 'Imagin',         'bank',   'imagin',        19572);
  insertSource.run(OWNER_ID, 'Manual',         'manual', null,            0);
});

tx();

console.log(`✓ Seeded ${CATS.length} categories, ${RULES.length} rules, 3 sources for user ${OWNER_ID} (set id ${myRulesSetId.id}).`);
db.close();
