'use strict';

/**
 * Журнал действий (ТЗ §8.2): кто, что, к какому объекту, когда.
 * Записи создаются в той же транзакции, что и изменение данных.
 */

const { broadcast } = require('./events');

function log(db, { userId, action, entityType, entityId, details }) {
  db.run(
    `INSERT INTO audit_log (user_id, action, entity_type, entity_id, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    userId ?? null,
    action,
    entityType,
    entityId ?? null,
    details ? JSON.stringify(details) : null,
    new Date().toISOString()
  );
}

function listAudit(db, { limit = 100, userId, entityType, entityId } = {}) {
  const clauses = [];
  const params = [];
  if (userId) {
    clauses.push('a.user_id = ?');
    params.push(userId);
  }
  if (entityType) {
    clauses.push('a.entity_type = ?');
    params.push(entityType);
  }
  if (entityId) {
    clauses.push('a.entity_id = ?');
    params.push(entityId);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.all(
    `SELECT a.id, a.user_id, a.action, a.entity_type, a.entity_id, a.details, a.created_at,
            u.display_name AS user_name, u.login AS user_login
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.user_id
       ${where}
      ORDER BY a.id DESC
      LIMIT ?`,
    ...params,
    Math.min(Number(limit) || 100, 500)
  );
  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    userName: row.user_name,
    userLogin: row.user_login,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    details: row.details ? JSON.parse(row.details) : null,
    createdAt: row.created_at,
  }));
}

function commitAuditAndBroadcast(entry, eventType) {
  // Вызывается после успешной коммита транзакции.
  if (eventType) broadcast(eventType);
  return entry;
}

module.exports = { log, listAudit, commitAuditAndBroadcast };
