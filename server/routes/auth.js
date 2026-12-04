'use strict';

/**
 * Вход, выход, текущий пользователь.
 * Ограничение попыток входа: не более 5 неудач за 10 минут на логин.
 */

const express = require('express');
const { unauthorized, tooManyRequests } = require('../lib/http');
const { asObject, requireString } = require('../lib/validate');
const { verifyPassword } = require('../lib/security');
const {
  createSession,
  sessionCookie,
  clearCookie,
  destroySession,
  requireAuth,
} = require('../middleware/auth');

const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;

function assertLoginAllowed(db, login) {
  const windowStart = new Date(Date.now() - ATTEMPT_WINDOW_MS).toISOString();
  const row = db.get(
    `SELECT COUNT(*) AS c FROM login_attempts
      WHERE login = ? AND success = 0 AND created_at >= ?`,
    login,
    windowStart
  );
  if (row.c >= MAX_FAILED_ATTEMPTS) {
    throw tooManyRequests('Слишком много попыток входа. Повторите попытку позже.');
  }
}

function recordAttempt(db, login, ip, success) {
  db.run(
    'INSERT INTO login_attempts (login, ip, success, created_at) VALUES (?, ?, ?, ?)',
    login,
    ip || '',
    success ? 1 : 0,
    new Date().toISOString()
  );
}

function createAuthRouter(db) {
  const router = express.Router();

  router.post('/login', (req, res) => {
    asObject(req.body);
    const login = requireString(req.body.login, 'Логин', { max: 50 });
    const password = requireString(req.body.password, 'Пароль', { max: 200 });
    const ip = req.ip || req.socket.remoteAddress || '';

    assertLoginAllowed(db, login);

    const user = db.get(
      'SELECT id, login, password_hash, display_name, role, active FROM users WHERE login = ?',
      login
    );
    const ok = user && user.active && verifyPassword(password, user.password_hash);
    recordAttempt(db, login, ip, !!ok);

    if (!ok) throw unauthorized('Неверный логин или пароль');

    const session = createSession(db, user.id, req.get('user-agent'));
    res.setHeader('Set-Cookie', sessionCookie(session.token, session.expires));
    res.json({
      user: {
        id: user.id,
        login: user.login,
        displayName: user.display_name,
        role: user.role,
      },
      csrfToken: session.csrfToken,
    });
  });

  router.post('/logout', (req, res) => {
    if (req.sessionToken) destroySession(db, req.sessionToken);
    res.setHeader('Set-Cookie', clearCookie());
    res.status(204).end();
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: req.user, csrfToken: req.auth.csrfToken });
  });

  return router;
}

module.exports = { createAuthRouter };
