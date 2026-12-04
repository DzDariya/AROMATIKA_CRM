'use strict';

/**
 * Авторизация: первоначальная настройка, вход, пароли,
 * CSRF, ограничение попыток, роли.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { startTestServer, createClient, setupAdmin } = require('./helpers');

test('первый администратор создаётся только один раз и без пароля в ответе', async () => {
  const server = await startTestServer();
  try {
    const client = createClient(server.baseUrl);

    const status = await client.call('GET', '/api/setup/status');
    assert.equal(status.needsSetup, true);

    const created = await client.call(
      'POST',
      '/api/setup',
      { login: 'admin', displayName: 'Администратор', password: 'admin-pass-1' },
      201
    );
    assert.equal(created.login, 'admin');
    assert.equal(created.role, 'admin');
    assert.equal(created.password, undefined, 'пароль не должен возвращаться');
    assert.equal(created.passwordHash, undefined);

    // Повторная настройка запрещена.
    await client.call('POST', '/api/setup', {}, 403);

    // Пароль не хранится открытым текстом.
    const row = server.db.get('SELECT password_hash FROM users WHERE login = ?', 'admin');
    assert.ok(row.password_hash.startsWith('scrypt$'), 'пароль должен храниться хешем scrypt');
    assert.ok(!row.password_hash.includes('admin-pass-1'), 'хеш не должен содержать пароль');
  } finally {
    await server.close();
  }
});

test('вход: неверный пароль — 401, верный — сессия и CSRF', async () => {
  const server = await startTestServer();
  try {
    await setupAdmin(createClient(server.baseUrl));
    const client = createClient(server.baseUrl);

    await client.call('POST', '/api/login', { login: 'admin', password: 'wrong-pass' }, 401);

    const data = await client.call('POST', '/api/login', {
      login: 'admin',
      password: 'admin-pass-1',
    });
    assert.ok(data.csrfToken, 'после входа выдаётся CSRF-токен');
    assert.equal(data.user.login, 'admin');

    const me = await client.call('GET', '/api/me');
    assert.equal(me.user.login, 'admin');
  } finally {
    await server.close();
  }
});

test('CSRF обязателен для изменяющих запросов', async () => {
  const server = await startTestServer();
  await setupAdmin(createClient(server.baseUrl));
  try {
    const client = createClient(server.baseUrl);
    await client.login('admin', 'admin-pass-1');

    // Запрос без CSRF-заголовка (пустое значение = токена нет).
    const r = await client.raw(
      'POST',
      '/api/staff',
      { login: 'x', displayName: 'x', role: 'barista', password: '12345678' },
      { 'X-CSRF-Token': '' }
    );
    assert.equal(r.status, 403, 'запрос без CSRF должен быть отклонён');
    assert.match(r.data.error, /CSRF/i);

    // С неверным токеном.
    const r2 = await client.raw(
      'POST',
      '/api/staff',
      { login: 'y', displayName: 'y', role: 'barista', password: '12345678' },
      { 'X-CSRF-Token': 'not-a-real-token' }
    );
    assert.equal(r2.status, 403);

    // GET-запросы работают без CSRF.
    await client.call('GET', '/api/catalog');
  } finally {
    await server.close();
  }
});

test('ограничение попыток входа: 5 неудач — 429', async () => {
  const server = await startTestServer();
  await setupAdmin(createClient(server.baseUrl));
  try {
    const client = createClient(server.baseUrl);

    let saw429 = false;
    for (let i = 0; i < 7; i += 1) {
      const r = await client.raw('POST', '/api/login', {
        login: 'admin',
        password: `wrong-${i}`,
      });
      if (r.status === 429) {
        saw429 = true;
        break;
      }
      assert.equal(r.status, 401, `попытка ${i + 1} должна дать 401`);
    }
    assert.ok(saw429, 'после 5 неудачных попыток должен вернуться 429');
  } finally {
    await server.close();
  }
});

test('роли: бариста не может создавать заказы и видеть журнал', async () => {
  const server = await startTestServer();
  const admin = createClient(server.baseUrl);
  await setupAdmin(admin);
  await admin.login('admin', 'admin-pass-1');
  await admin.call('POST', '/api/staff', {
    login: 'barista1',
    displayName: 'Бариста Анна',
    role: 'barista',
    password: 'barista-pass-1',
  }, 201);
  await admin.call('POST', '/api/staff', {
    login: 'waiter1',
    displayName: 'Официант Иван',
    role: 'waiter',
    password: 'waiter-pass-1',
  }, 201);
  try {
    const barista = createClient(server.baseUrl);
    await barista.login('barista1', 'barista-pass-1');
    await barista.call('POST', '/api/orders', { items: [{ productId: 1, qty: 1 }] }, 403);
    await barista.call('GET', '/api/audit', undefined, 403);
    await barista.call('POST', '/api/staff', {
      login: 'z',
      displayName: 'z',
      role: 'barista',
      password: '12345678',
    }, 403);

    const waiter = createClient(server.baseUrl);
    await waiter.login('waiter1', 'waiter-pass-1');
    // Официант не может отменять заказы (только админ) и редактировать каталог.
    await waiter.call('POST', '/api/orders/1/cancel', { reason: 'x' }, 403);
    await waiter.call('GET', '/api/audit', undefined, 403);
    // Но может создавать заказы.
    const order = await waiter.call('POST', '/api/orders', {
      requestId: 'waiter-order-1',
      items: [{ productId: 1, qty: 1, addonIds: [] }],
    }, 201);
    assert.ok(order.number > 0);
  } finally {
    await server.close();
  }
});

test('отключённый сотрудник не может войти', async () => {
  const server = await startTestServer();
  const admin = createClient(server.baseUrl);
  await setupAdmin(admin);
  await admin.login('admin', 'admin-pass-1');
  const created = await admin.call('POST', '/api/staff', {
    login: 'barista1',
    displayName: 'Бариста Анна',
    role: 'barista',
    password: 'barista-pass-1',
  }, 201);
  try {
    await admin.call('PATCH', `/api/staff/${created.id}`, { active: false });

    const barista = createClient(server.baseUrl);
    await barista.call('POST', '/api/login', { login: 'barista1', password: 'barista-pass-1' }, 401);

    // Включаем обратно — вход работает.
    await admin.call('PATCH', `/api/staff/${created.id}`, { active: true });
    await barista.login('barista1', 'barista-pass-1');
  } finally {
    await server.close();
  }
});
