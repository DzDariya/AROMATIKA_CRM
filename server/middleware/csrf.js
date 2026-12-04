'use strict';

/**
 * Защита от CSRF: для изменяющих запросов клиент передаёт заголовок
 * X-CSRF-Token со значением из текущей сессии. Токен сравнивается
 * по времени, не дающей утечки (timingSafeEqual).
 */

const crypto = require('node:crypto');
const { forbidden, badRequest } = require('../lib/http');

const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function csrfProtection(req, res, next) {
  if (!MUTATING.has(req.method)) return next();
  // Без сессии проверять нечего: вход и первоначальная настройка
  // дополнительно защищены ограничением попыток.
  if (!req.auth) return next();

  const header = req.get('x-csrf-token');
  if (!header) return next(forbidden('Отсутствует CSRF-токен'));
  if (!safeEqual(header, req.auth.csrfToken)) {
    return next(forbidden('Неверный CSRF-токен'));
  }
  return next();
}

module.exports = { csrfProtection, badRequest };
