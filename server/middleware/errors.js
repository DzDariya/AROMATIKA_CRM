'use strict';

/** Обработка ошибок: ответы JSON с понятными сообщениями, журнал важных ошибок. */

const { HttpError } = require('../lib/http');
const logger = require('../lib/logger');

function notFoundHandler(req, res) {
  res.status(404).json({ error: 'Маршрут не найден', code: 'NOT_FOUND' });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }

  if (err && err.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Некорректный JSON в запросе', code: 'BAD_REQUEST' });
    return;
  }

  logger.error('Необработанная ошибка запроса', {
    method: req.method,
    url: req.originalUrl,
    message: err && err.message,
    stack: err && err.stack,
  });
  res.status(500).json({ error: 'Внутренняя ошибка сервера', code: 'INTERNAL' });
}

module.exports = { notFoundHandler, errorHandler };
