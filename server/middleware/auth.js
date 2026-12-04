'use strict';

/**
 * Аутентификация: серверные cookie-сессии.
 * В cookie передаётся случайный токен, в базе — его SHA-256 хеш.
 * Права проверяются на сервере на каждом защищённом маршруте.
 */

const { parseCookies, serializeCookie } = require('../lib/cookies');
const { randomToken, sha256 } = require('../lib/security');
const { unauthorized, forbidden } = require('../lib/http');
const config = require('../config');

const COOKIE_NAME = 'aromatika_session';

function createSession(db, userId, userAgent) {
  const token = randomToken();
  const csrfToken = randomToken();
  const now = new Date();
  const expires = new Date(now.getTime() + config.sessionTtlHours * 3600 * 1000);
  db.run(
    `INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at, last_seen_at, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    sha256(token),
    userId,
    csrfToken,
    now.toISOString(),
    expires.toISOString(),
    now.toISOString(),
    userAgent ? String(userAgent).slice(0, 300) : null
  );
  return { token, csrfToken, expires };
}

function sessionCookie(token, expires) {
  return serializeCookie(COOKIE_NAME, token, {
    maxAge: Math.floor((expires.getTime() - Date.now()) / 1000),
    expires,
    httpOnly: true,
    sameSite: 'Strict',
  });
}

function clearCookie() {
  return serializeCookie(COOKIE_NAME, '', { maxAge: 0, httpOnly: true, sameSite: 'Strict' });
}

function destroySession(db, token) {
  if (!token) return;
  db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
}

/** Express-middleware: определяет текущую сессию (req.auth, req.user). */
function sessionMiddleware(db) {
  return function loadSession(req, res, next) {
    req.auth = null;
    req.user = null;
    req.sessionToken = null;

    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[COOKIE_NAME];
    if (!token) return next();

    const row = db.get(
      `SELECT s.token_hash, s.csrf_token, s.expires_at, s.last_seen_at,
              u.id, u.login, u.display_name, u.role, u.active
         FROM sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?`,
      sha256(token)
    );

    if (!row) return next();

    if (new Date(row.expires_at).getTime() <= Date.now()) {
      db.run('DELETE FROM sessions WHERE token_hash = ?', row.token_hash);
      res.setHeader('Set-Cookie', clearCookie());
      return next();
    }

    if (!row.active) {
      db.run('DELETE FROM sessions WHERE token_hash = ?', row.token_hash);
      res.setHeader('Set-Cookie', clearCookie());
      return next();
    }

    // Обновляем last_seen не чаще раза в минуту, чтобы не перегружать запись.
    if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
      db.run('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', new Date().toISOString(), row.token_hash);
    }

    req.sessionToken = token;
    req.auth = { csrfToken: row.csrf_token };
    req.user = {
      id: row.id,
      login: row.login,
      displayName: row.display_name,
      role: row.role,
    };
    return next();
  };
}

function requireAuth(req, res, next) {
  if (!req.user) return next(unauthorized());
  return next();
}

/** Требовать роль из списка. Вызывать после requireAuth. */
function requireRole(...roles) {
  return function roleGuard(req, res, next) {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) return next(forbidden());
    return next();
  };
}

module.exports = {
  COOKIE_NAME,
  createSession,
  sessionCookie,
  clearCookie,
  destroySession,
  sessionMiddleware,
  requireAuth,
  requireRole,
};
