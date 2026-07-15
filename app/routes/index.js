// app/routes/index.js
// Re-export all route modules so server.js can mount them by name
// without knowing the file layout. Add a new module here when you
// create a new file in this directory.

export { register as static }        from './static.js';
export { register as auth }          from './auth.js';
export { register as dashboard }     from './dashboard.js';
export { register as reports }       from './reports.js';
export { register as transactions }  from './transactions.js';
export { register as rules }         from './rules.js';
export { register as rule_sets }     from './rule_sets.js';
export { register as merchants }     from './merchants.js';
export { register as import }        from './import_routes.js';
export { register as locale }        from './locale.js';
