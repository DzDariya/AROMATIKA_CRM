'use strict';

/**
 * Восстановление базы данных CRM из резервной копии.
 *
 * ВАЖНО: перед восстановлением остановите сервер, иначе данные
 * в памяти сервера перезапишут восстановленную базу.
 *
 * Запуск:
 *   npm run restore -- backups/aromatika-2026-01-01_12-00-00.db
 *
 * Текущая база перед заменой сохраняется рядом как
 * pre-restore-<время>.db, чтобы восстановление можно было отменить.
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const config = require('../server/config');

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error('Укажите путь к резервной копии.');
    console.error('Пример: npm run restore -- backups/aromatika-2026-01-01_12-00-00.db');
    console.error('');
    console.error('Доступные копии:');
    const backupsDir = path.join(config.root, 'backups');
    if (fs.existsSync(backupsDir)) {
      const files = fs.readdirSync(backupsDir).filter((f) => f.endsWith('.db')).sort().reverse();
      if (files.length === 0) console.error('  (нет)');
      for (const f of files.slice(0, 10)) console.error(`  backups/${f}`);
    } else {
      console.error('  (папка backups не создана — выполните npm run backup)');
    }
    process.exit(1);
  }

  const srcPath = path.resolve(process.cwd(), arg);
  if (!fs.existsSync(srcPath)) {
    console.error(`Файл не найден: ${srcPath}`);
    process.exit(1);
  }

  // Проверяем, что это валидная база SQLite с нашей схемой.
  try {
    const check = new DatabaseSync(srcPath);
    const row = check.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
    check.close();
    if (!row) {
      console.error('Это не база данных CRM: отсутствует таблица users.');
      process.exit(1);
    }
  } catch (err) {
    console.error(`Не удалось открыть файл как базу SQLite: ${err.message}`);
    process.exit(1);
  }

  const dbPath = config.dbPath;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  // Сохраняем текущую базу, чтобы восстановление можно было отменить.
  if (fs.existsSync(dbPath)) {
    const prePath = `${dbPath}.pre-restore-${timestamp()}`;
    fs.copyFileSync(dbPath, prePath);
    console.log(`Текущая база сохранена: ${prePath}`);
  }

  // Удаляем WAL/SHM: их содержимое относится к старой базе.
  for (const suffix of ['-wal', '-shm']) {
    const f = `${dbPath}${suffix}`;
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }

  fs.copyFileSync(srcPath, dbPath);
  console.log(`База восстановлена из: ${srcPath}`);
  console.log(`Новое расположение:   ${dbPath}`);
  console.log('');
  console.log('Запустите сервер: npm start');
}

main();
