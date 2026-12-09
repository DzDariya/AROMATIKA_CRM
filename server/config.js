'use strict';

/**
 * Загрузка конфигурации CRM.
 * Читает файл .env (если есть) и отдаёт настройки приложения.
 * Значения из переменных окружения имеют приоритет над .env.
 * Секретных ключей в коде нет: сессии используются случайные токены,
 * хранящиеся в базе данных в виде хеша.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadDotEnv(path.join(ROOT, '.env'));

function intFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

const config = {
  root: ROOT,
  port: intFromEnv('PORT', 3000),
  host: process.env.HOST || '0.0.0.0',
  dbPath: process.env.DB_PATH
    ? path.resolve(ROOT, process.env.DB_PATH)
    : path.join(ROOT, 'data', 'aromatika.db'),
  sessionTtlHours: intFromEnv('SESSION_TTL_HOURS', 72),
  isTest: process.env.NODE_ENV === 'test',

  /**
   * Демо-режим публичной версии (DEMO_MODE=true).
   * При старте создаются учебные сотрудники и заполненные заказы,
   * а экран входа показывает гостевые доступы. Данные учебные:
   * реальная кофейня демо-режим не включает.
   */
  demoMode: process.env.DEMO_MODE === 'true',
  demoLogin: process.env.DEMO_LOGIN || 'demo',
  demoPassword: process.env.DEMO_PASSWORD || 'demo1234',
};

module.exports = config;
