'use strict';

/**
 * Разовая очистка рабочей базы перед внедрением оплаты.
 *
 * Решение владельца (04.12.2026): «удалить все старые заказы,
 * протестировать с новыми» — у существующих заказов нет записи
 * об оплате, и по новым правилам они не могут продолжить движение.
 *
 * Что удаляется:
 *  - заказы (каскадом — позиции, добавки, назначения, оплаты,
 *    возвраты, замены);
 *  - уведомления, привязанные к заказам;
 *  - записи журнала действий о заказах (entity_type = 'order').
 *
 * Что НЕ трогается: сотрудники, каталог, сессии, настройки.
 * Номера следующих заказов начнутся заново с 1 (номер — MAX+1).
 *
 * Запуск: node scripts/clear-orders.js (сервер лучше остановить).
 */

const config = require('../server/config');
const { openDatabase } = require('../server/db/connection');

const db = openDatabase(config.dbPath);

const ordersCount = db.get('SELECT COUNT(*) AS c FROM orders').c;
if (ordersCount === 0) {
  console.log('Заказов нет — очищать нечего.');
  db.close();
  process.exit(0);
}

const notificationsCount = db.get(
  'SELECT COUNT(*) AS c FROM notifications WHERE order_id IS NOT NULL'
).c;
const auditCount = db.get("SELECT COUNT(*) AS c FROM audit_log WHERE entity_type = 'order'").c;

db.transactionSync((tx) => {
  tx.run('DELETE FROM notifications WHERE order_id IS NOT NULL');
  tx.run("DELETE FROM audit_log WHERE entity_type = 'order'");
  tx.run('DELETE FROM orders');
});

const left = db.get('SELECT COUNT(*) AS c FROM orders').c;
console.log(`Удалено: заказов — ${ordersCount}, уведомлений о заказах — ${notificationsCount},`);
console.log(`записей журнала о заказах — ${auditCount}. Осталось заказов: ${left}.`);

db.close();
