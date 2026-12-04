'use strict';

/**
 * Подключение к базе данных SQLite через встроенный node:sqlite.
 *
 * Режимы:
 *  - WAL — параллельное чтение и запись для нескольких сотрудников;
 *  - foreign_keys — контроль ссылочной целостности;
 *  - busy_timeout — ожидание освобождения базы при кратковременной занятости.
 *
 * withTransaction выполняет операции в транзакции BEGIN IMMEDIATE
 * и повторяет попытку при временной занятости базы (SQLITE_BUSY / SQLITE_LOCKED).
 * Повтор безопасен: бизнес-операции дополнительно защищены условными
 * UPDATE (например, взятие заказа только со статусом «new»), поэтому
 * повтор не приводит к двойному выполнению.
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const RETRY_DELAYS_MS = [20, 40, 80, 150, 300];

function isBusyError(err) {
  if (!err) return false;
  const code = typeof err.errcode === 'number' ? err.errcode & 0xff : null;
  if (code === 5 || code === 6) return true; // SQLITE_BUSY, SQLITE_LOCKED
  const text = String(err.message || '');
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i.test(text);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA synchronous = NORMAL;');

  const helpers = {
    /** Одна строка или undefined. */
    get(sql, ...params) {
      return db.prepare(sql).get(...params);
    },
    /** Все строки. */
    all(sql, ...params) {
      return db.prepare(sql).all(...params);
    },
    /** INSERT/UPDATE/DELETE. Возвращает { changes, lastInsertRowid }. */
    run(sql, ...params) {
      return db.prepare(sql).run(...params);
    },
    exec(sql) {
      db.exec(sql);
    },

    /**
     * Выполнить fn внутри транзакции. При занятости базы — повторить
     * несколько раз с увеличивающейся задержкой.
     */
    async withTransaction(fn) {
      for (let attempt = 0; ; attempt += 1) {
        let began = false;
        try {
          db.exec('BEGIN IMMEDIATE');
          began = true;
          const result = await fn(helpers);
          db.exec('COMMIT');
          return result;
        } catch (err) {
          if (began) {
            try {
              db.exec('ROLLBACK');
            } catch {
              /* откат уже выполнен */
            }
          }
          if (isBusyError(err) && attempt < RETRY_DELAYS_MS.length) {
            await sleep(RETRY_DELAYS_MS[attempt]);
            continue;
          }
          throw err;
        }
      }
    },

    /** Синхронный вариант для простых операций без ожидания. */
    transactionSync(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn(helpers);
        db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* откат уже выполнен */
        }
        throw err;
      }
    },

    close() {
      db.close();
    },

    raw: db,
  };

  return helpers;
}

module.exports = { openDatabase, isBusyError };
