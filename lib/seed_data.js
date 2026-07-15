// lib/seed_data.js
// Canonical, user-editable defaults for the app: the 22 default
// categories and the 118 default categorisation rules. Re-used by
//   - lib/bootstrap.js  (new-user registration seeds a copy)
//   - lib/seed_data.js  (CLI scripts/seed.js seeds the owner)
//   - lib/rule_sets.js  (System Default set is built from this)
// Edit this file to add or change starter rules. To add a rule,
// append a { priority, match_field, match_type, match_pattern, cat }
// row to RULES. The cat must match a name in CATS above.

export const CATS = [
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

export const RULES = [
  { priority: 200, match_field: 'kind', match_type: 'equals',      match_pattern: 'PAYROLL',          cat: 'Payroll' },
  { priority: 200, match_field: 'kind', match_type: 'equals',      match_pattern: 'CARD_REFUND',      cat: 'Card refunds' },
  { priority: 200, match_field: 'kind', match_type: 'equals',      match_pattern: 'INTEREST_PAYMENT', cat: 'Bank interest' },
  { priority: 180, match_field: 'kind', match_type: 'equals',      match_pattern: 'BIZUM_RECEIVED',  cat: 'Transfers from people' },
  { priority: 180, match_field: 'kind', match_type: 'equals',      match_pattern: 'BIZUM_SENT',      cat: 'Transfers to people' },
  { priority: 180, match_field: 'kind', match_type: 'equals',      match_pattern: 'TRANSFER_IN',     cat: 'Transfers from accounts' },
  { priority: 180, match_field: 'kind', match_type: 'equals',      match_pattern: 'TRANSFER_OUT',    cat: 'Transfers to accounts' },
  { priority: 180, match_field: 'kind', match_type: 'equals',      match_pattern: 'TRANSFER_INSTANT_INBOUND',  cat: 'Transfers from accounts' },
  { priority: 180, match_field: 'kind', match_type: 'equals',      match_pattern: 'TRANSFER_INSTANT_OUTBOUND', cat: 'Transfers to accounts' },

  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'SHELL',         cat: 'Gas stations' },
  { priority: 150, match_field: 'description', match_type: 'starts_with', match_pattern: 'E.S.',       cat: 'Gas stations' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'CARBURANTS',    cat: 'Gas stations' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'PETROVALLES',   cat: 'Gas stations' },
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'MOEVE',         cat: 'Gas stations' },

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
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'Zettle_',      cat: 'Restaurants & bars' },  // payment processor for restaurants
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'CHAMPIONS',    cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'CARDE',        cat: 'Restaurants & bars' },  // CARDEDEU TAKEWAY
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'TOMAQUETERIA', cat: 'Restaurants & bars' },  // hypoth.
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'PANIMALIS',    cat: 'Restaurants & bars' },  // SumUp *Panimalis
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'SITO XURR',    cat: 'Restaurants & bars' },  // SumUp *Sito Xurr (churros)
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'Discocil',     cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'AMA ESPECTACULOS', cat: 'Restaurants & bars' },  // bar/club
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'GLOVO',          cat: 'Restaurants & bars' },  // delivery
  { priority: 150, match_field: 'description', match_type: 'contains', match_pattern: 'FRANKFURT',     cat: 'Restaurants & bars' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'CAN 60',         cat: 'Restaurants & bars' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'AIRBAR',         cat: 'Restaurants & bars' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'OCELL PUPUT',    cat: 'Restaurants & bars' },

  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'GOOGLE',         cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'SUPERCELL',      cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'TEBEX',          cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'HRKGAME',        cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'SKINPORT',       cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'EPIC GAMES',     cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'GAIJIN',         cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'ANTHROPIC',      cat: 'Subscriptions & digital' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'NANONOBLE',      cat: 'Subscriptions & digital' },  // OpenRouter? LLM API

  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'PELUKERIA',      cat: 'Personal care & services' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'PERRUQUERS',     cat: 'Personal care & services' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'ATELIER HAIR',   cat: 'Personal care & services' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'GERRY ST TROPEZ', cat: 'Personal care & services' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'FARMACIA',       cat: 'Personal care & services' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'SOLA Y ROURA',   cat: 'Personal care & services' },  // veterinaria? esthetic?
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'SOL I CERA',     cat: 'Personal care & services' },

  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'PCCOMPONENTES',  cat: 'Electronics & hardware' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'MEDIAMARKT',      cat: 'Electronics & hardware' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'APPLE',           cat: 'Electronics & hardware' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'NINTENDO',        cat: 'Electronics & hardware' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'PLAYSTATION',     cat: 'Electronics & hardware' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'XBOX',            cat: 'Electronics & hardware' },

  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'DECATHLON',      cat: 'Clothing & shopping' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'MOTOCARD',       cat: 'Clothing & shopping' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'BIKING POINT',   cat: 'Clothing & shopping' },  // bike shop, also has workshops but we'll catch those with the Vehicle & workshop rules below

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

  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'RENFE',          cat: 'Transport & mobility' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'METRO BARCELONA', cat: 'Transport & mobility' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'TUNELSPAN',      cat: 'Transport & mobility' },  // toll
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'P-APP',          cat: 'Transport & mobility' },  // parking app
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'ESTACIONAMENT',  cat: 'Transport & mobility' },  // BSM
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'PUMSA',          cat: 'Transport & mobility' },  // Mataró parking

  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'OCINE',          cat: 'Entertainment' },  // cinema
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'RADIKAL',        cat: 'Entertainment' },  // music club
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'TCB 2025 GIRA',  cat: 'Entertainment' },  // concerts
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'BIG FUN',        cat: 'Entertainment' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'EVS. SING.',     cat: 'Entertainment' },
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'WOLF BARCELONA ',cat: 'Entertainment' },
  { priority: 140, match_field: 'description', match_type: 'contains', match_pattern: 'FOURVENUES',     cat: 'Entertainment' },

  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'ATISAE',         cat: 'Taxes & fees' },  // ITV
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'TECNOCAMPUS',    cat: 'Taxes & fees' },  // university
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'FOTO GRUP',      cat: 'Taxes & fees' },  // official photos
  { priority: 130, match_field: 'description', match_type: 'contains', match_pattern: 'LM LLISSA',      cat: 'Taxes & fees' },  // municipal?

  { priority: 200, match_field: 'kind', match_type: 'equals',      match_pattern: 'INVESTMENT',      cat: 'Investments' },
  { priority: 200, match_field: 'kind', match_type: 'equals',      match_pattern: 'BUY',             cat: 'Investments' },
  { priority: 200, match_field: 'kind', match_type: 'equals',      match_pattern: 'SELL',            cat: 'Investments' },

  { priority: 250, match_field: 'description', match_type: 'equals', match_pattern: 'invest',         cat: 'Transfers to accounts' },
  { priority: 250, match_field: 'description', match_type: 'equals', match_pattern: 'inversio',       cat: 'Transfers to accounts' },
  { priority: 250, match_field: 'description', match_type: 'equals', match_pattern: 'inversion',      cat: 'Transfers to accounts' },

];
