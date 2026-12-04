'use strict';

/**
 * Конкурентность: одновременные действия нескольких сотрудников.
 * Проверяет атомарность взятия заказа, распределения позиций
 * и создания заказов с одинаковым requestId.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { startTestServer, createClient, setupAdmin } = require('./helpers');

async function prepare() {
  const server = await startTestServer();
  const admin = createClient(server.baseUrl);
  await setupAdmin(admin);
  await admin.login('admin', 'admin-pass-1');
  for (const [login, name, role, pass] of [
    ['waiter1', 'Официант Иван', 'waiter', 'waiter-pass-1'],
    ['barista1', 'Бариста Анна', 'barista', 'barista-pass-1'],
    ['barista2', 'Бариста Олег', 'barista', 'barista-pass-2'],
    ['barista3', 'Бариста Мария', 'barista', 'barista-pass-3'],
  ]) {
    await admin.call('POST', '/api/staff', {
      login,
      displayName: name,
      role,
      password: pass,
    }, 201);
  }

  const clients = {};
  for (const [login, pass] of [
    ['waiter1', 'waiter-pass-1'],
    ['barista1', 'barista-pass-1'],
    ['barista2', 'barista-pass-2'],
    ['barista3', 'barista-pass-3'],
  ]) {
    clients[login] = createClient(server.baseUrl);
    await clients[login].login(login, pass);
  }

  const catalog = await admin.call('GET', '/api/catalog');
  const croissant = catalog.products.find((p) => p.name === 'Классический круассан');
  return { server, admin, ...clients, croissant };
}

test('параллельное взятие заказа: берёт ровно один бариста', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter1.call('POST', '/api/orders', {
      requestId: 'race-take-1',
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
      paymentMethod: 'card',
    }, 201);

    const baristas = [ctx.barista1, ctx.barista2, ctx.barista3];
    const results = await Promise.allSettled(
      baristas.map((b) => b.raw('POST', `/api/orders/${order.id}/take`, {}))
    );

    const ok = results.filter((r) => r.status === 'fulfilled' && r.value.status === 200);
    const conflicts = results.filter(
      (r) => r.status === 'fulfilled' && r.value.status === 409
    );

    assert.equal(ok.length, 1, 'заказ должен взять ровно один бариста');
    assert.equal(conflicts.length, 2, 'остальные получают 409');

    const detail = await ctx.admin.call('GET', `/api/orders/${order.id}`);
    assert.equal(detail.status, 'in_progress');
    assert.ok(detail.responsible, 'ответственный назначен');

    // В базе один открытый ответственный.
    const open = ctx.server.db.get(
      'SELECT COUNT(*) AS c FROM orders WHERE id = ? AND responsible_id IS NOT NULL',
      order.id
    );
    assert.equal(open.c, 1);
  } finally {
    await ctx.server.close();
  }
});

test('параллельное назначение исполнителя позиции: один победитель', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter1.call('POST', '/api/orders', {
      requestId: 'race-assign-1',
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
      paymentMethod: 'card',
    }, 201);
    const taken = await ctx.barista1.call('POST', `/api/orders/${order.id}/take`, {});
    const itemId = taken.items[0].id;

    const staffList = await ctx.admin.call('GET', '/api/staff');
    const b2 = staffList.users.find((u) => u.login === 'barista2');
    const b3 = staffList.users.find((u) => u.login === 'barista3');

    // Два одновременных назначения разных исполнителей.
    const [r1, r2] = await Promise.all([
      ctx.barista1.raw('POST', `/api/orders/${order.id}/items/${itemId}/assign`, {
        assigneeId: b2.id,
      }),
      ctx.barista1.raw('POST', `/api/orders/${order.id}/items/${itemId}/assign`, {
        assigneeId: b3.id,
      }),
    ]);

    // Назначение — операция переназначения: оба запроса могут пройти
    // (транзакции сериализуются), но итог — ровно одно открытое назначение.
    for (const r of [r1, r2]) {
      assert.ok([200, 409].includes(r.status), `неожиданный статус ${r.status}`);
    }

    const detail = await ctx.admin.call('GET', `/api/orders/${order.id}`);
    const item = detail.items.find((i) => i.id === itemId);
    assert.ok(item.assignee, 'исполнитель назначен');
    assert.ok([b2.id, b3.id].includes(item.assignee.id));

    // Открытых назначений ровно одно — гарантия базы (уникальный индекс).
    const open = ctx.server.db.all(
      'SELECT * FROM item_assignments WHERE order_item_id = ? AND ended_at IS NULL',
      itemId
    );
    assert.equal(open.length, 1, 'ровно одно открытое назначение');
    assert.ok([b2.id, b3.id].includes(open[0].assignee_id));
  } finally {
    await ctx.server.close();
  }
});

test('параллельное взятие статуса позиции: статус меняется один раз', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter1.call('POST', '/api/orders', {
      requestId: 'race-status-1',
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
      paymentMethod: 'card',
    }, 201);
    const taken = await ctx.barista1.call('POST', `/api/orders/${order.id}/take`, {});
    const itemId = taken.items[0].id;

    // Двойное «в работе» одновременно: первый переводит, второй
    // идемпотентен (тот же статус) — оба получают 200, но статус
    // меняется ровно один раз (в журнал — одна запись).
    const [r1, r2] = await Promise.all([
      ctx.barista1.raw('POST', `/api/orders/${order.id}/items/${itemId}/status`, {
        status: 'in_progress',
      }),
      ctx.barista1.raw('POST', `/api/orders/${order.id}/items/${itemId}/status`, {
        status: 'in_progress',
      }),
    ]);
    for (const r of [r1, r2]) {
      assert.ok([200, 409].includes(r.status), `неожиданный статус ${r.status}`);
    }

    // После успеха статус в базе ровно in_progress.
    const row = ctx.server.db.get('SELECT status FROM order_items WHERE id = ?', itemId);
    assert.equal(row.status, 'in_progress');

    // Переход зафиксирован в истории один раз.
    const changes = ctx.server.db.all(
      "SELECT * FROM audit_log WHERE action = 'item_status_changed' AND entity_id = ?",
      order.id
    );
    assert.equal(changes.length, 1, 'одна запись о смене статуса');

    // А вот недопустимое значение статуса даёт 400,
    // а конфликтный переход (ready → in_progress после завершения) — 409.
    const r3 = await ctx.barista1.raw('POST', `/api/orders/${order.id}/items/${itemId}/status`, {
      status: 'pending',
    });
    assert.equal(r3.status, 400, 'значение вне списка переходов отклоняется');

    const r4 = await ctx.barista1.raw('POST', `/api/orders/${order.id}/items/${itemId}/status`, {
      status: 'ready',
    });
    assert.equal(r4.status, 200, 'следующий переход разрешён');
    const r5 = await ctx.barista1.raw('POST', `/api/orders/${order.id}/items/${itemId}/status`, {
      status: 'in_progress',
    });
    assert.equal(r5.status, 409, 'возврат из ready запрещён');
  } finally {
    await ctx.server.close();
  }
});

test('параллельное создание заказов с одним requestId: создаётся один заказ', async () => {
  const ctx = await prepare();
  try {
    const payload = {
      requestId: 'race-create-1',
      items: [{ productId: ctx.croissant.id, qty: 1, addonIds: [] }],
    };
    const results = await Promise.allSettled(
      [1, 2, 3, 4].map(() => ctx.waiter1.raw('POST', '/api/orders', payload))
    );

    const created = results
      .filter((r) => r.status === 'fulfilled' && r.value.status === 201)
      .map((r) => r.value.data.id);
    assert.equal(created.length, 4, 'все четыре запроса должны получить заказ (идемпотентность)');

    const ids = new Set(created);
    assert.equal(ids.size, 1, 'все запросы вернули один и тот же заказ');

    const count = ctx.server.db.get(
      'SELECT COUNT(*) AS c FROM orders WHERE request_id = ?',
      'race-create-1'
    );
    assert.equal(count.c, 1, 'в базе одна запись');
  } finally {
    await ctx.server.close();
  }
});

test('параллельные действия не ломают итоговую сумму заказа', async () => {
  const ctx = await prepare();
  try {
    // Два официанта одновременно создают по заказу — суммы считаются независимо.
    const [a, b] = await Promise.all([
      ctx.waiter1.call('POST', '/api/orders', {
        requestId: 'race-sum-1',
        items: [{ productId: ctx.croissant.id, qty: 3, addonIds: [] }],
      }, 201),
      ctx.waiter1.call('POST', '/api/orders', {
        requestId: 'race-sum-2',
        items: [{ productId: ctx.croissant.id, qty: 5, addonIds: [] }],
      }, 201),
    ]);
    assert.equal(a.totalKopecks, 39000, '3 × 130 ₽');
    assert.equal(b.totalKopecks, 65000, '5 × 130 ₽');
    assert.notEqual(a.id, b.id);
  } finally {
    await ctx.server.close();
  }
});
