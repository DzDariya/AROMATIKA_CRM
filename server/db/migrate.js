'use strict';

/**
 * Применение миграций схемы.
 * Файлы *.sql из server/db/migrations выполняются по порядку имён,
 * каждый — один раз; применённые фиксируются в таблице schema_migrations.
 */

const fs = require('node:fs');
const path = require('node:path');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

function ensureMigrationsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    );
  `);
}

function appliedMigrations(db) {
  const rows = db.all('SELECT name FROM schema_migrations');
  return new Set(rows.map((r) => r.name));
}

function migrate(db) {
  ensureMigrationsTable(db);
  const done = appliedMigrations(db);
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    db.transactionSync((tx) => {
      tx.exec(sql);
      tx.run(
        'INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)',
        file,
        new Date().toISOString()
      );
    });
    applied.push(file);
  }
  return applied;
}

module.exports = { migrate };
