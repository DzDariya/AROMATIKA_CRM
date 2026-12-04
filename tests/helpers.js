'use strict';

/**
 * Общие помощники для тестов: временная база, миграции, каталог,
 * HTTP-клиент с cookie-сессией и CSRF (как у настоящего браузера).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase } = require('../server/db/connection');
const { migrate } = require('../server/db/migrate');
const { seedCatalog } = require('../server/db/seed');
const { createApp } = require('../server/app');

/**
 * Поднимает приложение на свободном порту с базой во временной папке.
 * Возвращает { baseUrl, db, close, seed }.
 */
async function startTestServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aromatika-test-'));
  const dbPath = path.join(dir, 'test.db');
  const db = openDatabase(dbPath);
  migrate(db);
  seedCatalog(db);

  const app = createApp(db);
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function close() {
    await new Promise((resolve) => {
      server.close(resolve);
      // Соединения fetch держатся открытыми (keep-alive) — закрываем принудительно.
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
    try {
      db.close();
    } catch {
      /* уже закрыта */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return { baseUrl, db, close, dir };
}

/**
 * HTTP-клиент с cookie-банкой. Хранит cookie и CSRF-токен,
 * повторяет запрос при истечении CSRF (как api.js на клиенте).
 */
function createClient(baseUrl) {
  const cookies = new Map();
  let csrf = null;

  function cookieHeader() {
    return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  function storeCookies(res) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const raw of list) {
      const [pair] = raw.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = decodeURIComponent(pair.slice(i + 1).trim());
      if (value) cookies.set(name, value);
      else cookies.delete(name);
    }
  }

  async function raw(method, path, body, headers = {}) {
    const hasBody = body !== undefined && method !== 'GET' && method !== 'HEAD';
    const h = { ...headers };
    if (hasBody) h['Content-Type'] = 'application/json';
    // Явно переданный заголовок имеет приоритет (нужно для проверок отказа).
    if (csrf && !('X-CSRF-Token' in h)) h['X-CSRF-Token'] = csrf;
    if (cookies.size > 0) h.Cookie = cookieHeader();
    const res = await fetch(baseUrl + path, {
      method,
      headers: h,
      body: hasBody ? JSON.stringify(body) : undefined,
    });
    storeCookies(res);
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, data, headers: res.headers };
  }

  /** Запрос с ожидаемым статусом: бросает ошибку при расхождении. */
  async function call(method, path, body, expect = 200) {
    let r = await raw(method, path, body);
    // CSRF мог устареть (перезапуск) — обновляем токен и повторяем один раз.
    if (r.status === 403 && r.data && /CSRF/i.test(r.data.error || '')) {
      const me = await raw('GET', '/api/me');
      if (me.status === 200) {
        csrf = me.data.csrfToken;
        r = await raw(method, path, body);
      }
    }
    if (r.status !== expect) {
      throw new Error(
        `${method} ${path} -> ${r.status} (ожидалось ${expect}): ${JSON.stringify(r.data).slice(0, 300)}`
      );
    }
    return r.data;
  }

  async function login(login, password) {
    cookies.clear();
    csrf = null;
    const data = await call('POST', '/api/login', { login, password });
    csrf = data.csrfToken;
    return data.user;
  }

  return { call, raw, login, cookies };
}

/** Первый администратор для тестов (создаётся через штатный /api/setup). */
async function setupAdmin(client) {
  return client.call(
    'POST',
    '/api/setup',
    { login: 'admin', displayName: 'Администратор', password: 'admin-pass-1' },
    201
  );
}

module.exports = { startTestServer, createClient, setupAdmin };
