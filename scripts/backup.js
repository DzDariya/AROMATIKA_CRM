'use strict';

/**
 * Резервное копирование базы данных CRM.
 *
 * Использует VACUUM INTO: SQLite создаёт согласованный снимок базы
 * даже при активной записи (WAL), без остановки сервера.
 *
 * Запуск:  npm run backup
 * Результат: backups/aromatika-YYYY-MM-DD_HH-mm-ss.db
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const config = require('../server/config');

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function main() {
  const dbPath = config.dbPath;
  if (!fs.existsSync(dbPath)) {
    console.error(`База данных не найдена: ${dbPath}`);
    console.error('Сначала запустите сервер один раз, чтобы создать базу.');
    process.exit(1);
  }

  const backupsDir = path.join(ROOT, 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });

  const outPath = path.join(backupsDir, `aromatika-${timestamp()}.db`);

  const db = new DatabaseSync(dbPath);
  try {
    // VACUUM INTO запрещён, если путь уже существует — проверяем заранее.
    if (fs.existsSync(outPath)) {
      throw new Error(`Файл уже существует: ${outPath}`);
    }
    db.exec(`VACUUM INTO '${outPath.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }

  const size = fs.statSync(outPath).size;
  console.log('Резервная копия создана:');
  console.log(`  ${outPath}`);
  console.log(`  Размер: ${(size / 1024).toFixed(1)} КБ`);
  console.log('');
  console.log('Храните копии в надёжном месте (внешний диск или второй компьютер).');
}

main();
