'use strict';

/**
 * Шина событий для SSE: сервер сообщает подключённым рабочим местам,
 * что данные изменились. Клиент после события перезапрашивает данные —
 * так изменения видны на всех компьютерах практически в реальном времени.
 */

const { EventEmitter } = require('node:events');

const hub = new EventEmitter();
hub.setMaxListeners(0); // подключено много рабочих мест

/**
 * Оповестить все подключённые клиенты об изменении данных.
 * type: orders_changed | catalog_changed | staff_changed |
 *       notification | audit_changed
 */
function broadcast(type, payload = {}) {
  hub.emit('update', { type, ...payload, at: Date.now() });
}

module.exports = { hub, broadcast };
