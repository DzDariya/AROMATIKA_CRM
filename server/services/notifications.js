'use strict';

/**
 * Внутренние уведомления (ТЗ §8.1). Внешние уведомления в MVP нет.
 * Уведомление привязано к заказу и ведёт к его карточке.
 */

const { broadcast } = require('./events');

function create(db, { userId, orderId = null, type, title, body }) {
  const now = new Date().toISOString();
  const result = db.run(
    `INSERT INTO notifications (user_id, order_id, type, title, body, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    userId,
    orderId,
    type,
    title,
    body,
    now
  );
  const notification = {
    id: Number(result.lastInsertRowid),
    userId,
    orderId,
    type,
    title,
    body,
    readAt: null,
    createdAt: now,
  };
  // Доставляем конкретному сотруднику на все его открытые вкладки.
  broadcast('notification', { userId, notification });
  return notification;
}

/** Уведомить нескольких сотрудников (например, всех бариста). */
function createForUsers(db, userIds, payload) {
  const created = [];
  for (const userId of new Set(userIds)) {
    created.push(create(db, { ...payload, userId }));
  }
  return created;
}

function listForUser(db, userId, { unreadOnly = false, limit = 50 } = {}) {
  const rows = db.all(
    `SELECT n.id, n.user_id, n.order_id, n.type, n.title, n.body, n.read_at, n.created_at,
            o.number AS order_number
       FROM notifications n
       LEFT JOIN orders o ON o.id = n.order_id
      WHERE n.user_id = ? ${unreadOnly ? 'AND n.read_at IS NULL' : ''}
      ORDER BY n.id DESC
      LIMIT ?`,
    userId,
    Math.min(Number(limit) || 50, 200)
  );
  return rows.map(mapRow);
}

function unreadCount(db, userId) {
  const row = db.get(
    'SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL',
    userId
  );
  return row ? row.c : 0;
}

function markRead(db, userId, notificationId) {
  const result = db.run(
    'UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL',
    new Date().toISOString(),
    notificationId,
    userId
  );
  return result.changes > 0;
}

function markAllRead(db, userId) {
  const result = db.run(
    'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL',
    new Date().toISOString(),
    userId
  );
  return result.changes;
}

function mapRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    orderId: row.order_id,
    orderNumber: row.order_number ?? null,
    type: row.type,
    title: row.title,
    body: row.body,
    readAt: row.read_at,
    createdAt: row.created_at,
  };
}

module.exports = { create, createForUsers, listForUser, unreadCount, markRead, markAllRead };
