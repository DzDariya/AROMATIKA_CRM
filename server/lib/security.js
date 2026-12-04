'use strict';

/**
 * Безопасность: хеширование паролей (scrypt из node:crypto),
 * генерация случайных токенов сессий, хеширование токенов.
 * Секретных ключей в исходном коде нет.
 */

const crypto = require('node:crypto');

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto
    .scryptSync(String(password), salt, KEY_LEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P })
    .toString('hex');
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  try {
    const parts = String(stored).split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [, n, r, p, salt, expected] = parts;
    const actual = crypto.scryptSync(String(password), salt, KEY_LEN, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
    });
    const expectedBuf = Buffer.from(expected, 'hex');
    if (actual.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actual, expectedBuf);
  } catch {
    return false;
  }
}

/** Случайный токен сессии (передаётся в cookie в открытом виде). */
function randomToken() {
  return crypto.randomBytes(32).toString('base64url');
}

/** SHA-256 токена — именно он хранится в базе. */
function sha256(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

module.exports = { hashPassword, verifyPassword, randomToken, sha256 };
