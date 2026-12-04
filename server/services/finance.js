'use strict';

/**
 * Оплата, возвраты и замены (дополнение к ТЗ, разделы 2–7).
 *
 * Правила:
 *  - заказ оплачивается полностью один раз; частичная оплата не допускается
 *    (уникальный индекс payments.order_id);
 *  - без записи об оплате заказ нельзя взять в приготовление;
 *  - возврат оформляется тем же способом, которым была произведена оплата;
 *  - при замене на более дорогой продукт клиент не доплачивает разницу,
 *    при замене на более дешёвый разница возвращается автоматически;
 *  - каждая операция связана с сотрудником и попадает в журнал;
 *  - выручка = оплаты − возвраты; факт выдачи оплатой не считается.
 */

const { forbidden, notFound, conflict } = require('../lib/http');
const { asObject, requireOneOf } = require('../lib/validate');
const audit = require('./audit');
const notifications = require('./notifications');
const { broadcast } = require('./events');

const PAYMENT_METHODS = ['cash', 'card', 'sbp'];

function nowIso() {
  return new Date().toISOString();
}

function isAdmin(user) {
  return user.role === 'admin';
}

/** Проверка способа оплаты: cash | card | sbp. */
function parseMethod(value, field = 'Способ оплаты') {
  return requireOneOf(value, field, PAYMENT_METHODS);
}

/** Оплата заказа (полная сумма). Доступ: создатель заказа или администратор. */
function payOrder(db, user, id, body = {}) {
  asObject(body);
  const method = parseMethod(body.method);

  db.transactionSync((tx) => {
    const order = tx.get('SELECT * FROM orders WHERE id = ?', id);
    if (!order) throw notFound('Заказ не найден');
    if (order.status === 'cancelled' || order.status === 'issued') {
      throw conflict('Этот заказ уже завершён');
    }
    if (!(isAdmin(user) || order.created_by === user.id)) {
      throw forbidden('Оплату принимает создатель заказа или администратор');
    }
    if (tx.get('SELECT id FROM payments WHERE order_id = ?', id)) {
      throw conflict('Заказ уже оплачен');
    }
    const timestamp = nowIso();
    tx.run(
      `INSERT INTO payments (order_id, amount_kopecks, method, paid_by, paid_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      order.total_kopecks,
      method,
      user.id,
      timestamp,
      timestamp
    );
    audit.log(tx, {
      userId: user.id,
      action: 'payment_recorded',
      entityType: 'order',
      entityId: id,
      details: { number: order.number, amountKopecks: order.total_kopecks, method },
    });
  });

  // Оплаченный заказ поступает в очередь приготовления — уведомляем бариста.
  notifyBaristas(db, id);
  broadcast('orders_changed');
}

/** Уведомить всех бариста, что заказ оплачен и поступил в очередь. */
function notifyBaristas(db, orderId) {
  const order = db.get(
    `SELECT o.id, o.number, p.id AS payment_id
       FROM orders o JOIN payments p ON p.order_id = o.id
      WHERE o.id = ?`,
    orderId
  );
  if (!order) return; // без оплаты уведомления нет — заказ не уходит в приготовление
  const baristas = db.all("SELECT id FROM users WHERE role = 'barista' AND active = 1");
  notifications.createForUsers(
    db,
    baristas.map((b) => b.id),
    {
      orderId,
      type: 'new_order',
      title: 'Новый заказ',
      body: `Заказ №${order.number} оплачен и поступил в очередь`,
    }
  );
}

/* ------------------------------------------------------------------ */
/* Внутренние помощники для транзакций (используются в orders.js)      */
/* ------------------------------------------------------------------ */

/** Запись об оплате заказа или null. */
function getPayment(tx, orderId) {
  return tx.get('SELECT * FROM payments WHERE order_id = ?', orderId) || null;
}

/** Вставить запись о возврате внутри транзакции. */
function insertRefund(tx, { orderId, itemId = null, kind, amountKopecks, method, reason, userId }) {
  const timestamp = nowIso();
  const result = tx.run(
    `INSERT INTO refunds (order_id, order_item_id, kind, amount_kopecks, method, reason, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    orderId,
    itemId,
    kind,
    amountKopecks,
    method,
    reason,
    userId,
    timestamp
  );
  return Number(result.lastInsertRowid);
}

/** Стоимость активных (не отменённых) позиций заказа. */
function activeTotal(tx, orderId) {
  const row = tx.get(
    "SELECT COALESCE(SUM(line_total_kopecks), 0) AS total FROM order_items WHERE order_id = ? AND status <> 'cancelled'",
    orderId
  );
  return row.total;
}

/* ------------------------------------------------------------------ */
/* Финансовая статистика и история операций (администратор)            */
/* ------------------------------------------------------------------ */

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/** Сводка по финансам + история операций (ТЗ-дополнение §6–§7). */
function getFinance(db, { operationLimit = 200 } = {}) {
  const totals = db.get(`
    SELECT
      (SELECT COUNT(*) FROM payments) AS paidOrders,
      (SELECT COALESCE(SUM(amount_kopecks), 0) FROM payments) AS salesTotal,
      (SELECT COALESCE(SUM(amount_kopecks), 0) FROM refunds) AS refundsTotal,
      (SELECT COUNT(*) FROM refunds WHERE kind = 'full') AS fullRefunds,
      (SELECT COUNT(*) FROM refunds WHERE kind = 'item') AS itemRefunds,
      (SELECT COUNT(*) FROM refunds WHERE kind = 'difference') AS differenceRefunds,
      (SELECT COUNT(*) FROM replacements) AS replacements
  `);

  const todayStart = startOfToday();
  const today = db.get(
    `
    SELECT
      (SELECT COUNT(*) FROM payments WHERE paid_at >= ?) AS paidOrders,
      (SELECT COALESCE(SUM(amount_kopecks), 0) FROM payments WHERE paid_at >= ?) AS salesTotal,
      (SELECT COALESCE(SUM(amount_kopecks), 0) FROM refunds WHERE created_at >= ?) AS refundsTotal
  `,
    todayStart,
    todayStart,
    todayStart
  );

  const refundReasons = db.all(
    `SELECT COALESCE(reason, 'Без причины') AS reason,
            COUNT(*) AS count,
            COALESCE(SUM(amount_kopecks), 0) AS amountKopecks
       FROM refunds
      GROUP BY reason
      ORDER BY count DESC, amountKopecks DESC`
  );

  const replacementReasons = db.all(
    `SELECT reason, COUNT(*) AS count
       FROM replacements
      GROUP BY reason
      ORDER BY count DESC, reason ASC`
  );

  return {
    stats: {
      paidOrders: totals.paidOrders,
      salesTotalKopecks: totals.salesTotal,
      refundsTotalKopecks: totals.refundsTotal,
      netKopecks: totals.salesTotal - totals.refundsTotal,
      fullRefunds: totals.fullRefunds,
      itemRefunds: totals.itemRefunds,
      differenceRefunds: totals.differenceRefunds,
      replacements: totals.replacements,
      today: {
        paidOrders: today.paidOrders,
        salesTotalKopecks: today.salesTotal,
        refundsTotalKopecks: today.refundsTotal,
        netKopecks: today.salesTotal - today.refundsTotal,
      },
      refundReasons,
      replacementReasons,
    },
    operations: listOperations(db, operationLimit),
  };
}

/** История финансовых операций: оплаты, возвраты, замены. */
function listOperations(db, limit) {
  const payments = db.all(
    `SELECT 'payment' AS kind, NULL AS refundKind, o.number AS orderNumber,
            p.amount_kopecks AS amountKopecks, p.method AS method,
            NULL AS reason, p.paid_at AS at,
            p.paid_by AS user_id, u.display_name AS user_name
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       LEFT JOIN users u ON u.id = p.paid_by`
  );
  const refunds = db.all(
    `SELECT 'refund' AS kind, r.kind AS refundKind, o.number AS orderNumber,
            r.amount_kopecks AS amountKopecks, r.method AS method,
            r.reason AS reason, r.created_at AS at,
            r.created_by AS user_id, u.display_name AS user_name
       FROM refunds r
       JOIN orders o ON o.id = r.order_id
       LEFT JOIN users u ON u.id = r.created_by`
  );
  const replacements = db.all(
    `SELECT 'replacement' AS kind, NULL AS refundKind, o.number AS orderNumber,
            (r.new_price_kopecks - r.original_price_kopecks) AS amountKopecks,
            NULL AS method, r.reason AS reason, r.created_at AS at,
            r.created_by AS user_id, u.display_name AS user_name,
            r.original_name AS originalName, r.new_name AS newName,
            r.difference_kopecks AS differenceKopecks,
            r.client_consented AS clientConsented
       FROM replacements r
       JOIN orders o ON o.id = r.order_id
       LEFT JOIN users u ON u.id = r.created_by`
  );

  const operations = [
    ...payments.map((p) => ({ ...p, originalName: null, newName: null, differenceKopecks: null, clientConsented: null })),
    ...refunds.map((r) => ({ ...r, originalName: null, newName: null, differenceKopecks: null, clientConsented: null })),
    ...replacements,
  ]
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, limit);

  return operations.map((op) => ({
    kind: op.kind,
    refundKind: op.refundKind,
    orderNumber: op.orderNumber,
    amountKopecks: op.amountKopecks,
    method: op.method,
    reason: op.reason,
    at: op.at,
    user: op.user_id ? { id: op.user_id, displayName: op.user_name } : null,
    originalName: op.originalName,
    newName: op.newName,
    differenceKopecks: op.differenceKopecks,
    clientConsented: Boolean(op.clientConsented),
  }));
}

module.exports = {
  PAYMENT_METHODS,
  parseMethod,
  payOrder,
  notifyBaristas,
  getPayment,
  insertRefund,
  activeTotal,
  getFinance,
  listOperations,
};
