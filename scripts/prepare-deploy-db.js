'use strict';

/**
 * Разовая подготовка чистой базы для продакшена (хостинг).
 *
 * Берёт последнюю резервную копию, удаляет из неё тестовые заказы
 * (решение владельца от 04.12.2026 — тестовые заказы в продакшен не
 * переносим) и сохраняет файл в backups/aromatika-clean.db для заливки
 * на хостинг. Рабочая база data/aromatika.db не изменяется.
 *
 * Запуск: node scripts/prepare-deploy-db.js
 */

const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../server/db/connection');

const backupsDir = path.join(__dirname, '..', 'backups');
const files = fs
  .readdirSync(backupsDir)
  .filter((f) => f.endsWith('.db') && f !== 'aromatika-clean.db')
  .map((f) => ({ f, t: fs.statSync(path.join(backupsDir, f)).mtimeMs }))
  .sort((a, b) => b.t - a.t);

if (files.length === 0) {
  console.error('Резервных копий нет — сначала запустите npm run backup.');
  process.exit(1);
}

const src = path.join(backupsDir, files[0].f);
const dst = path.join(backupsDir, 'aromatika-clean.db');
fs.copyFileSync(src, dst);

const db = openDatabase(dst);

const ordersCount = db.get('SELECT COUNT(*) AS c FROM orders').c;
const notificationsCount = db.get(
  'SELECT COUNT(*) AS c FROM notifications WHERE order_id IS NOT NULL'
).c;
const auditCount = db.get("SELECT COUNT(*) AS c FROM audit_log WHERE entity_type = 'order'").c;

db.transactionSync((tx) => {
  tx.run('DELETE FROM notifications WHERE order_id IS NOT NULL');
  tx.run("DELETE FROM audit_log WHERE entity_type = 'order'");
  tx.run('DELETE FROM orders');
  tx.run("DELETE FROM audit_log WHERE entity_type IN ('payment', 'refund', 'replacement')");
});

db.close();

// Подчищаем служебные файлы WAL/SHM, чтобы на хостинг ушёл один файл.
for (const suffix of ['-wal', '-shm']) {
  const p = dst + suffix;
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

const users = dbOpenCount(path.join(backupsDir, 'aromatika-clean.db'));
console.log(`Источник:  ${files[0].f}`);
console.log(`Удалено:   заказов — ${ordersCount}, уведомлений — ${notificationsCount}, записей журнала — ${auditCount}`);
console.log(`Сотрудников в базе: ${users}`);
console.log(`Файл для заливки: ${dst}`);

function dbOpenCount(p) {
  const d = openDatabase(p);
  const c = d.get('SELECT COUNT(*) AS c FROM users').c;
  d.close();
  for (const suffix of ['-wal', '-shm']) {
    const f = p + suffix;
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  return c;
}
