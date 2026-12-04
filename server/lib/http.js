'use strict';

/** Ошибки HTTP со статусом и понятным сообщением для интерфейса. */

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || undefined;
  }
}

const badRequest = (message) => new HttpError(400, message, 'BAD_REQUEST');
const unauthorized = (message = 'Требуется вход в систему') =>
  new HttpError(401, message, 'UNAUTHORIZED');
const forbidden = (message = 'Недостаточно прав') => new HttpError(403, message, 'FORBIDDEN');
const notFound = (message = 'Не найдено') => new HttpError(404, message, 'NOT_FOUND');
const conflict = (message) => new HttpError(409, message, 'CONFLICT');
const tooManyRequests = (message) => new HttpError(429, message, 'TOO_MANY_REQUESTS');

module.exports = {
  HttpError,
  badRequest,
  unauthorized,
  forbidden,
  notFound,
  conflict,
  tooManyRequests,
};
