'use strict';

/**
 * Сотрудники: учётные записи, роли, загрузка бариста.
 * Управление — только администратор. Список для назначения
 * доступен всем авторизованным (только имя, роль, активность).
 */

const { badRequest, conflict, notFound, forbidden } = require('../lib/http');
const { asObject, requireString, requireOneOf, optionalInt } = require('../lib/validate');
const { hashPassword } = require('../lib/security');
const audit = require('./audit');
const { broadcast } = require('./events');

const ROLES = ['admin', 'waiter', 'barista'];
const MIN_PASSWORD_LENGTH = 8;

function isAdmin(user) {
  return user.role === 'admin';
}

function mapUser(row) {
  return {
    id: row.id,
    login: row.login,
    displayName: row.display_name,
    role: row.role,
    active: !!row.active,
    createdAt: row.created_at,
  };
}

/** Список для назначений: без паролей и лишних данных. */
function listBasic(db) {
  return db
    .all('SELECT id, login, display_name, role, active FROM users ORDER BY active DESC, display_name')
    .map((r) => ({
      id: r.id,
      login: r.login,
      displayName: r.display_name,
      role: r.role,
      active: !!r.active,
    }));
}

function listManaged(db) {
  return db.all('SELECT * FROM users ORDER BY active DESC, display_name').map(mapUser);
}

/**
 * Загрузка сотрудников (ТЗ §6.4): заказы в ответственности,
 * назначенные позиции, ожидание и выполнение.
 */
function getLoad(db) {
  const users = db.all(
    "SELECT id, display_name, role FROM users WHERE active = 1 AND role IN ('barista', 'admin') ORDER BY display_name"
  );
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayIso = todayStart.toISOString();

  return users.map((u) => {
    const openOrders = db.get(
      `SELECT COUNT(*) AS c FROM orders
        WHERE responsible_id = ? AND status NOT IN ('issued', 'cancelled')`,
      u.id
    ).c;
    const assignedItems = db.get(
      `SELECT COUNT(*) AS c FROM order_items
        WHERE assignee_id = ? AND status IN ('pending', 'in_progress')`,
      u.id
    ).c;
    const inProgressItems = db.get(
      "SELECT COUNT(*) AS c FROM order_items WHERE assignee_id = ? AND status = 'in_progress'",
      u.id
    ).c;
    const waitingItems = db.get(
      "SELECT COUNT(*) AS c FROM order_items WHERE assignee_id = ? AND status = 'pending'",
      u.id
    ).c;
    const doneToday = db.get(
      `SELECT COUNT(*) AS c FROM order_items
        WHERE assignee_id = ? AND status = 'ready' AND finished_at >= ?`,
      u.id,
      todayIso
    ).c;
    return {
      id: u.id,
      displayName: u.display_name,
      role: u.role,
      openOrders,
      assignedItems,
      inProgressItems,
      waitingItems,
      doneToday,
    };
  });
}

function countActiveAdmins(db) {
  return db.get("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND active = 1").c;
}

function createUser(db, actor, body) {
  asObject(body);
  const login = requireString(body.login, 'Логин', { min: 3, max: 50 });
  const displayName = requireString(body.displayName, 'Имя', { min: 1, max: 100 });
  const role = requireOneOf(body.role, 'Роль', ROLES);
  const password = requireString(body.password, 'Пароль', { min: MIN_PASSWORD_LENGTH, max: 200 });

  if (!/^[A-Za-z0-9._-]+$/.test(login)) {
    throw badRequest('Логин может содержать только латинские буквы, цифры, точку, дефис и подчёркивание');
  }

  const dup = db.get('SELECT id FROM users WHERE login = ?', login);
  if (dup) throw conflict('Сотрудник с таким логином уже существует');

  const now = new Date().toISOString();
  const result = db.run(
    `INSERT INTO users (login, password_hash, display_name, role, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)`,
    login,
    hashPassword(password),
    displayName,
    role,
    now,
    now
  );
  const id = Number(result.lastInsertRowid);
  audit.log(db, {
    userId: actor.id,
    action: 'user_created',
    entityType: 'user',
    entityId: id,
    details: { login, role, displayName },
  });
  broadcast('staff_changed');
  return mapUser(db.get('SELECT * FROM users WHERE id = ?', id));
}

function updateUser(db, actor, id, body) {
  asObject(body);
  const existing = db.get('SELECT * FROM users WHERE id = ?', id);
  if (!existing) throw notFound('Сотрудник не найден');

  const displayName =
    body.displayName !== undefined ? requireString(body.displayName, 'Имя', { min: 1, max: 100 }) : existing.display_name;
  const role = body.role !== undefined ? requireOneOf(body.role, 'Роль', ROLES) : existing.role;
  const active = body.active !== undefined ? (body.active ? 1 : 0) : existing.active;
  const password =
    body.password !== undefined && body.password !== ''
      ? requireString(body.password, 'Пароль', { min: MIN_PASSWORD_LENGTH, max: 200 })
      : null;

  // Нельзя оставить систему без активного администратора
  // и нельзя отключить самого себя.
  const losesAdmin =
    existing.role === 'admin' && existing.active === 1 && (role !== 'admin' || active === 0);
  if (losesAdmin) {
    if (id === actor.id) throw forbidden('Нельзя изменить собственную учётную запись этим способом');
    if (countActiveAdmins(db) <= 1) throw conflict('Нельзя отключить последнего администратора');
  }
  if (active === 0 && id === actor.id) {
    throw forbidden('Нельзя отключить собственную учётную запись');
  }

  db.transactionSync((tx) => {
    tx.run(
      `UPDATE users SET display_name = ?, role = ?, active = ?, updated_at = ? WHERE id = ?`,
      displayName,
      role,
      active,
      new Date().toISOString(),
      id
    );
    if (password) {
      tx.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(password), id);
    }
    if (active === 0) {
      // Закрываем активные сессии отключённого сотрудника.
      tx.run('DELETE FROM sessions WHERE user_id = ?', id);
    }
    audit.log(tx, {
      userId: actor.id,
      action: 'user_updated',
      entityType: 'user',
      entityId: id,
      details: {
        login: existing.login,
        roleChanged: role !== existing.role,
        role,
        active: !!active,
        passwordChanged: !!password,
      },
    });
  });
  broadcast('staff_changed');
  return mapUser(db.get('SELECT * FROM users WHERE id = ?', id));
}

module.exports = { listBasic, listManaged, getLoad, createUser, updateUser, ROLES, MIN_PASSWORD_LENGTH };
