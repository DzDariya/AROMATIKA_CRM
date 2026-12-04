'use strict';

/**
 * Простые валидаторы входных данных. Все проверки — на сервере.
 */

const { badRequest } = require('./http');

function asObject(value, message = 'Ожидается объект') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest(message);
  }
  return value;
}

function requireString(value, field, { min = 1, max = 500 } = {}) {
  if (typeof value !== 'string') throw badRequest(`Поле «${field}» должно быть текстом`);
  const trimmed = value.trim();
  if (trimmed.length < min) throw badRequest(`Поле «${field}» не может быть пустым`);
  if (trimmed.length > max) {
    throw badRequest(`Поле «${field}» слишком длинное (максимум ${max} символов)`);
  }
  return trimmed;
}

function optionalString(value, field, { max = 500 } = {}) {
  if (value === undefined || value === null || value === '') return null;
  return requireString(value, field, { max });
}

function requireInt(value, field, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n)) {
    throw badRequest(`Поле «${field}» должно быть целым числом`);
  }
  if (n < min) throw badRequest(`Поле «${field}» не может быть меньше ${min}`);
  if (n > max) throw badRequest(`Поле «${field}» не может быть больше ${max}`);
  return n;
}

function optionalInt(value, field, opts = {}) {
  if (value === undefined || value === null || value === '') return null;
  return requireInt(value, field, opts);
}

function requireOneOf(value, field, allowed) {
  if (!allowed.includes(value)) {
    throw badRequest(`Недопустимое значение поля «${field}»`);
  }
  return value;
}

/** Идентификатор из пути запроса: положительное целое число. */
function pathId(value, field = 'Идентификатор') {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw badRequest(`Некорректный ${field.toLowerCase()}`);
  return n;
}

module.exports = {
  asObject,
  requireString,
  optionalString,
  requireInt,
  optionalInt,
  requireOneOf,
  pathId,
};
