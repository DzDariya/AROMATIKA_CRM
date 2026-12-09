'use strict';

/**
 * Первоначальная настройка: создание первого администратора.
 * Работает, только пока в системе нет ни одного сотрудника.
 */

const express = require('express');
const config = require('../config');
const { forbidden, badRequest, tooManyRequests } = require('../lib/http');
const { asObject, requireString } = require('../lib/validate');
const { hashPassword } = require('../lib/security');
const { requireRole } = require('../middleware/auth');
const audit = require('../services/audit');
const logger = require('../lib/logger');
const { broadcast } = require('../services/events');

const MIN_PASSWORD_LENGTH = 8;

function createSystemRouter(db) {
  const router = express.Router();

  const needsSetup = () => db.get('SELECT COUNT(*) AS c FROM users').c === 0;

  router.get('/setup/status', (req, res) => {
    res.json({ needsSetup: needsSetup() });
  });

  router.post('/setup', (req, res) => {
    if (!needsSetup()) {
      throw forbidden('Первоначальная настройка уже выполнена');
    }
    asObject(req.body);
    const login = requireString(req.body.login, 'Логин', { min: 3, max: 50 });
    const displayName = requireString(req.body.displayName, 'Имя', { min: 1, max: 100 });
    const password = requireString(req.body.password, 'Пароль', {
      min: MIN_PASSWORD_LENGTH,
      max: 200,
    });
    if (!/^[A-Za-z0-9._-]+$/.test(login)) {
      throw badRequest('Логин может содержать только латинские буквы, цифры, точку, дефис и подчёркивание');
    }

    const now = new Date().toISOString();
    const result = db.transactionSync((tx) => {
      if (tx.get('SELECT COUNT(*) AS c FROM users').c > 0) {
        throw forbidden('Первоначальная настройка уже выполнена');
      }
      return tx.run(
        `INSERT INTO users (login, password_hash, display_name, role, active, created_at, updated_at)
         VALUES (?, ?, ?, 'admin', 1, ?, ?)`,
        login,
        hashPassword(password),
        displayName,
        now,
        now
      );
    });

    const id = Number(result.lastInsertRowid);
    audit.log(db, {
      userId: id,
      action: 'system_setup',
      entityType: 'user',
      entityId: id,
      details: { login },
    });
    logger.info('Создан первый администратор', { login });
    broadcast('staff_changed');
    res.status(201).json({ id, login, displayName, role: 'admin' });
  });

  router.get('/health', (req, res) => {
    res.json({ ok: true, time: new Date().toISOString() });
  });

  /**
   * Доступы публичного демо. Отдаются только при DEMO_MODE=true —
   * в рабочей кофейне маршрут всегда отвечает { enabled: false }
   * и никаких данных не раскрывает.
   */
  router.get('/demo', (req, res) => {
    if (!config.demoMode) {
      res.json({ enabled: false });
      return;
    }
    res.json({
      enabled: true,
      login: config.demoLogin,
      password: config.demoPassword,
      hint: 'Учебные данные: заказы, сотрудники и суммы вымышлены и сбрасываются при каждом деплое.',
    });
  });

  return router;
}

module.exports = { createSystemRouter, MIN_PASSWORD_LENGTH };
