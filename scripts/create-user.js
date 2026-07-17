// scripts/create-user.js
// Create a new user. Minimum password length 10.

import Database from 'better-sqlite3';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { hashPassword } from '../lib/auth.js';
import { createInterface } from 'node:readline';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DB_PATH = process.env.DB_PATH || join(ROOT, 'data', 'finance.db');

const [, , username, password] = process.argv;
if (!username || !password) {
  console.log('Usage: create-user <username> <password>  (min 10 chars)');
  process.exit(2);
}
if (password.length < 10) {
  console.error('Password must be at least 10 characters.');
  process.exit(2);
}

const db = new Database(DB_PATH);
const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
if (existing) {
  console.error(`User "${username}" already exists.`);
  process.exit(1);
}
const hash = await hashPassword(password);
const info = db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run(username, hash);
console.log(`[create-user] Created user "${username}" (id=${info.lastInsertRowid})`);
db.close();
