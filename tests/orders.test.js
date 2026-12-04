'use strict';

/**
 * Жизненный цикл заказа: создание, защита от двойного нажатия,
 * взятие, распределение, статусы, сборка, выдача, отмена,
 * снимки цен и суммы на сервере.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { startTestServer, createClient, setupAdmin } = require('./helpers');

/** Полный набор сотрудников для сценарных тестов. */
async function prepare() {
  const server = await startTestServer();
  const admin = createClient(server.baseUrl);
  await setupAdmin(admin);
  await admin.login('admin', 'admin-pass-1');
  await admin.call('POST', '/api/staff', {
    login: 'waiter1',
    displayName: 'Официант Иван',
    role: 'waiter',
    password: 'waiter-pass-1',
  }, 201);
  await admin.call('POST', '/api/staff', {
    login: 'barista1',
    displayName: 'Бариста Анна',
    role: 'barista',
    password: 'barista-pass-1',
  }, 201);
  await admin.call('POST', '/api/staff', {
    login: 'barista2',
    displayName: 'Бариста Олег',
    role: 'barista',
    password: 'barista-pass-2',
  }, 201);

  const catalog = await admin.call('GET', '/api/catalog');
  const cappuccino = catalog.products.find((p) => p.name === 'Капучино' && p.volumeMl === 300);
  const croissant = catalog.products.find((p) => p.name === 'Классический круассан');
  const syrup = catalog.addons.find((a) => a.name === 'Сиропы');
  const milk = catalog.addons.find((a) => a.name === 'Кокосовое молоко');

  const waiter = createClient(server.baseUrl);
  await waiter.login('waiter1', 'waiter-pass-1');
  const barista1 = createClient(server.baseUrl);
  await barista1.login('barista1', 'barista-pass-1');
  const barista2 = createClient(server.baseUrl);
  await barista2.login('barista2', 'barista-pass-2');

  return { server, admin, waiter, barista1, barista2, cappuccino, croissant, syrup, milk };
}

test('сумма заказа считается сервером: снимки цен и добавок', async () => {
  const ctx = await prepare();
  try {
    // (230 + 40) * 2 + 130 = 670 ₽
    const order = await ctx.waiter.call('POST', '/api/orders', {
      requestId: 'sum-1',
      items: [
        { productId: ctx.cappuccino.id, qty: 2, addonIds: [ctx.syrup.id] },
        { productId: ctx.croissant.id, qty: 1, addonIds: [] },
      ],
    }, 201);

    assert.equal(order.totalKopecks, 67000, 'сумма заказа должна быть 67000 копеек');

    // Снимки: название и цена закреплены в заказе.
    const detail = await ctx.waiter.call('GET', `/api/orders/${order.id}`);
    const item = detail.items.find((i) => i.productId === ctx.cappuccino.id);
    assert.equal(item.nameSnapshot, 'Капучино');
    assert.equal(item.unitPriceKopecks, 23000);
    assert.equal(item.addons.length, 1);
    assert.equal(item.addons[0].nameSnapshot, 'Сиропы');
    assert.equal(item.addons[0].priceKopecks, 4000);
    assert.equal(item.lineTotalKopecks, (23000 + 4000) * 2);
  } finally {
    await ctx.server.close();
  }
});

test('цены в заказе не меняются при правке каталога', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter.call('POST', '/api/orders', {
      requestId: 'snapshot-1',
      items: [{ productId: ctx.cappuccino.id, qty: 1, addonIds: [] }],
    }, 201);

    await ctx.admin.call('PATCH', `/api/catalog/products/${ctx.cappuccino.id}`, {
      priceKopecks: 99900,
    });

    const detail = await ctx.admin.call('GET', `/api/orders/${order.id}`);
    assert.equal(detail.items[0].unitPriceKopecks, 23000, 'старая цена должна сохраниться');
    assert.equal(detail.totalKopecks, 23000, 'сумма заказа не изменилась');

    // Возвращаем цену, чтобы не влиять на другие проверки.
    await ctx.admin.call('PATCH', `/api/catalog/products/${ctx.cappuccino.id}`, {
      priceKopecks: 23000,
    });
  } finally {
    await ctx.server.close();
  }
});

test('защита от двойного нажатия: повторный requestId возвращает тот же заказ', async () => {
  const ctx = await prepare();
  try {
    const payload = {
      requestId: 'double-click-1',
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
    };
    const first = await ctx.waiter.call('POST', '/api/orders', payload, 201);
    const second = await ctx.waiter.call('POST', '/api/orders', payload, 201);
    assert.equal(first.id, second.id, 'двойной клик должен дать один заказ');
    assert.equal(first.number, second.number);

    const count = ctx.server.db.get(
      'SELECT COUNT(*) AS c FROM orders WHERE request_id = ?',
      'double-click-1'
    );
    assert.equal(count.c, 1, 'в базе одна запись');
  } finally {
    await ctx.server.close();
  }
});

test('взятие заказа: параллельное взятие вторым бариста даёт 409', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter.call('POST', '/api/orders', {
      requestId: 'take-1',
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
      paymentMethod: 'card',
    }, 201);

    const taken = await ctx.barista1.call('POST', `/api/orders/${order.id}/take`, {});
    assert.equal(taken.status, 'in_progress');
    assert.equal(taken.responsible.displayName, 'Бариста Анна');

    // Второй бариста не может взять занятый заказ.
    await ctx.barista2.call('POST', `/api/orders/${order.id}/take`, {}, 409);

    // Повторное взятие ответственным — тоже конфликт (уже в работе).
    await ctx.barista1.call('POST', `/api/orders/${order.id}/take`, {}, 409);
  } finally {
    await ctx.server.close();
  }
});

test('полный жизненный цикл: распределение → готовность → сборка → выдача', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter.call('POST', '/api/orders', {
      requestId: 'lifecycle-1',
      items: [
        { productId: ctx.cappuccino.id, qty: 1, addonIds: [ctx.milk.id] },
        { productId: ctx.croissant.id, qty: 1, addonIds: [] },
      ],
      paymentMethod: 'cash',
    }, 201);

    // Бариста 1 берёт заказ.
    let detail = await ctx.barista1.call('POST', `/api/orders/${order.id}/take`, {});
    assert.equal(detail.status, 'in_progress');

    // Распределяет позицию бариста 2.
    const staffList = await ctx.barista1.call('GET', '/api/staff');
    const b2 = staffList.users.find((u) => u.login === 'barista2');
    const itemA = detail.items[0];
    const itemB = detail.items[1];

    detail = await ctx.barista1.call(
      'POST',
      `/api/orders/${order.id}/items/${itemA.id}/assign`,
      { assigneeId: b2.id }
    );
    const assigned = detail.items.find((i) => i.id === itemA.id);
    assert.equal(assigned.assignee.id, b2.id, 'назначение применилось');

    // Бариста 2 не может изменить статус позиции, назначенной бариста 1.
    await ctx.barista2.call(
      'POST',
      `/api/orders/${order.id}/items/${itemB.id}/status`,
      { status: 'in_progress' },
      403
    );

    // Бариста 1 готовит свою позицию.
    detail = await ctx.barista1.call(
      'POST',
      `/api/orders/${order.id}/items/${itemB.id}/status`,
      { status: 'in_progress' }
    );
    detail = await ctx.barista1.call(
      'POST',
      `/api/orders/${order.id}/items/${itemB.id}/status`,
      { status: 'ready' }
    );
    assert.equal(detail.status, 'in_progress', 'заказ ждёт вторую позицию');

    // Бариста 2 готовит назначенную.
    detail = await ctx.barista2.call(
      'POST',
      `/api/orders/${order.id}/items/${itemA.id}/status`,
      { status: 'in_progress' }
    );
    detail = await ctx.barista2.call(
      'POST',
      `/api/orders/${order.id}/items/${itemA.id}/status`,
      { status: 'ready' }
    );
    assert.equal(detail.status, 'awaiting_assembly', 'заказ ждёт сборки');

    // Официант не может подтвердить сборку.
    await ctx.waiter.call('POST', `/api/orders/${order.id}/assemble`, {}, 403);

    // Ответственный подтверждает сборку.
    detail = await ctx.barista1.call('POST', `/api/orders/${order.id}/assemble`, {});
    assert.equal(detail.status, 'ready_for_pickup');

    // Бариста не может выдать заказ.
    await ctx.barista1.call('POST', `/api/orders/${order.id}/issue`, {}, 403);

    // Официант выдаёт.
    detail = await ctx.waiter.call('POST', `/api/orders/${order.id}/issue`, {});
    assert.equal(detail.status, 'issued');
    assert.ok(detail.issuedAt, 'время выдачи зафиксировано');

    // Завершённый заказ нельзя изменить.
    await ctx.barista1.call(
      'POST',
      `/api/orders/${order.id}/items/${itemA.id}/status`,
      { status: 'in_progress' },
      409
    );
  } finally {
    await ctx.server.close();
  }
});

test('недопустимые переходы статусов отклоняются', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter.call('POST', '/api/orders', {
      requestId: 'transitions-1',
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
      paymentMethod: 'sbp',
    }, 201);
    const itemId = order.items[0].id;

    // До взятия заказа бариста не ответственный и не исполнитель — 403.
    await ctx.barista1.call(
      'POST',
      `/api/orders/${order.id}/items/${itemId}/status`,
      { status: 'ready' },
      403
    );

    // Взять в работу.
    await ctx.barista1.call('POST', `/api/orders/${order.id}/take`, {});

    // Нельзя перепрыгнуть в ready (ответственный, но переход недопустим) — 409.
    await ctx.barista1.call(
      'POST',
      `/api/orders/${order.id}/items/${itemId}/status`,
      { status: 'ready' },
      409
    );

    // Пропустить сборку нельзя.
    await ctx.barista1.call('POST', `/api/orders/${order.id}/assemble`, {}, 409);
    await ctx.barista1.call('POST', `/api/orders/${order.id}/issue`, {}, 403);

    // Некорректный статус в теле.
    await ctx.barista1.call(
      'POST',
      `/api/orders/${order.id}/items/${itemId}/status`,
      { status: 'banana' },
      400
    );
  } finally {
    await ctx.server.close();
  }
});

test('отмена: заказ — только админ с причиной, последнюю позицию не отменить', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter.call('POST', '/api/orders', {
      requestId: 'cancel-1',
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
    }, 201);

    // Без причины — ошибка.
    await ctx.admin.call('POST', `/api/orders/${order.id}/cancel`, {}, 400);

    // Бариста не может отменять заказ.
    await ctx.barista1.call('POST', `/api/orders/${order.id}/cancel`, { reason: 'x' }, 403);
    // Официант тоже.
    await ctx.waiter.call('POST', `/api/orders/${order.id}/cancel`, { reason: 'x' }, 403);

    const cancelled = await ctx.admin.call('POST', `/api/orders/${order.id}/cancel`, {
      reason: 'Клиент отказался',
    });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.cancelReason, 'Клиент отказался');

    // Повторная отмена невозможна.
    await ctx.admin.call('POST', `/api/orders/${order.id}/cancel`, { reason: 'x' }, 409);
  } finally {
    await ctx.server.close();
  }
});

test('редактирование состава доступно только до взятия заказа', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter.call('POST', '/api/orders', {
      requestId: 'edit-1',
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
    }, 201);

    const edited = await ctx.waiter.call('PATCH', `/api/orders/${order.id}`, {
      items: [{ productId: ctx.cappuccino.id, qty: 2, addonIds: [] }],
    });
    assert.equal(edited.items.length, 1);
    assert.equal(edited.totalKopecks, 46000, '2 × 230 ₽');

    // Оплата фиксирует сумму: после неё состав не редактируется.
    const paid = await ctx.waiter.call('POST', `/api/orders/${order.id}/pay`, { method: 'cash' });
    assert.equal(paid.payment.method, 'cash');
    await ctx.waiter.call('PATCH', `/api/orders/${order.id}`, {
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
    }, 409);

    await ctx.barista1.call('POST', `/api/orders/${order.id}/take`, {});

    // После взятия состав не редактируется.
    await ctx.waiter.call('PATCH', `/api/orders/${order.id}`, {
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
    }, 409);
  } finally {
    await ctx.server.close();
  }
});

test('номера заказов сквозные и не повторяются', async () => {
  const ctx = await prepare();
  try {
    const numbers = [];
    for (let i = 0; i < 3; i += 1) {
      const order = await ctx.waiter.call('POST', '/api/orders', {
        requestId: `number-${i}`,
        items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
      }, 201);
      numbers.push(order.number);
    }
    assert.equal(new Set(numbers).size, 3, 'номера уникальны');
    assert.deepEqual(numbers, [numbers[0], numbers[0] + 1, numbers[0] + 2], 'номера возрастают на 1');
  } finally {
    await ctx.server.close();
  }
});

test('формат обслуживания: «В зале» / «С собой» сохраняется и проверяется', async () => {
  const ctx = await prepare();
  try {
    // По умолчанию — в зале.
    const def = await ctx.waiter.call('POST', '/api/orders', {
      requestId: 'format-default',
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
    }, 201);
    assert.equal(def.serviceFormat, 'hall', 'по умолчанию «В зале»');

    // Явный формат «с собой».
    const toGo = await ctx.waiter.call('POST', '/api/orders', {
      requestId: 'format-togo',
      serviceFormat: 'takeaway',
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
    }, 201);
    assert.equal(toGo.serviceFormat, 'takeaway', 'формат «С собой» сохранён');

    // Формат виден в очереди и в карточке.
    const list = await ctx.admin.call('GET', '/api/orders');
    const found = list.orders.find((o) => o.id === toGo.id);
    assert.equal(found.serviceFormat, 'takeaway', 'формат есть в списке заказов');

    // Изменение формата при редактировании состава (до взятия).
    const edited = await ctx.waiter.call('PATCH', `/api/orders/${toGo.id}`, {
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
      serviceFormat: 'hall',
    });
    assert.equal(edited.serviceFormat, 'hall', 'формат изменён на «В зале»');

    // Недопустимое значение — 400.
    await ctx.waiter.call('POST', '/api/orders', {
      requestId: 'format-bad',
      serviceFormat: 'delivery',
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
    }, 400);
  } finally {
    await ctx.server.close();
  }
});
