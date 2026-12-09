'use strict';

/**
 * Тесты публичного демо-режима: наполнение свежей базы учебными
 * данными, защита от повторного запуска и отключение по умолчанию.
 */

const test = require('node:test');
const assert = require('node:assert');

const { startTestServer, createClient } = require('./helpers');
const { seedDemo } = require('../server/demo/seed');

const ACCESS = { login: 'demo', password: 'demo1234' };

test('демо-наполнение создаёт сотрудников и заказы во всех статусах', async () => {
  const { baseUrl, close } = await startTestServer();
  try {
    const result = await seedDemo({ baseUrl, ...ACCESS });
    assert.strictEqual(result.skipped, undefined, 'свежая база должна наполняться');
    assert.ok(result.orders >= 6, `создано заказов: ${result.orders}`);

    const admin = createClient(baseUrl);
    await admin.login(ACCESS.login, ACCESS.password);

    const staff = await admin.call('GET', '/api/staff/manage');
    assert.strictEqual(staff.users.length, 3, 'админ + официант + бариста');

    const issued = await admin.call('GET', '/api/orders?status=issued');
    assert.ok(issued.orders.length >= 2, 'есть выданные заказы');
    for (const order of issued.orders) assert.strictEqual(order.paid, true);

    const open = await admin.call('GET', '/api/orders?status=new,in_progress,awaiting_assembly,ready_for_pickup');
    assert.ok(open.orders.length >= 4, 'очередь заполнена заказами в работе');

    const cancelled = await admin.call('GET', '/api/orders?status=cancelled');
    assert.strictEqual(cancelled.orders.length, 1, 'отменённый заказ создаёт возврат');
    const detail = await admin.call('GET', `/api/orders/${cancelled.orders[0].id}`);
    assert.ok(detail.refunds && detail.refunds.length === 1, 'оплата возвращена');

    const dashboard = await admin.call('GET', '/api/dashboard');
    assert.ok(dashboard.counts.issuedToday >= 2, 'панель показывает выданные за сегодня');
  } finally {
    await close();
  }
});

test('повторное наполнение не дублирует данные', async () => {
  const { baseUrl, close } = await startTestServer();
  try {
    await seedDemo({ baseUrl, ...ACCESS });
    const second = await seedDemo({ baseUrl, ...ACCESS });
    assert.strictEqual(second.skipped, true, 'второй запуск — пропуск');

    const admin = createClient(baseUrl);
    await admin.login(ACCESS.login, ACCESS.password);
    const staff = await admin.call('GET', '/api/staff/manage');
    assert.strictEqual(staff.users.length, 3, 'сотрудники не задублировались');
  } finally {
    await close();
  }
});

test('без DEMO_MODE эндпоинт доступов ничего не раскрывает', async () => {
  const { baseUrl, close } = await startTestServer();
  try {
    const guest = createClient(baseUrl);
    const demo = await guest.call('GET', '/api/demo');
    assert.strictEqual(demo.enabled, false, 'рабочий режим не отдаёт доступы');
    assert.strictEqual(demo.login, undefined);
    assert.strictEqual(demo.password, undefined);
  } finally {
    await close();
  }
});
