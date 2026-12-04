'use strict';

/**
 * Дополнение к ТЗ: оплата, возвраты, замены, права и финансовая
 * статистика (разделы 2–8 дополняющего ТЗ).
 *
 * Ключевые правила:
 *  - заказ оплачивается полностью при оформлении; неоплаченный заказ
 *    нельзя взять в приготовление;
 *  - возврат — тем же способом, что и оплата; замена — с согласия клиента;
 *  - за более дорогой продукт клиент не доплачивает, за более дешёвый
 *    разница возвращается;
 *  - выручка = оплаты − возвраты; замены не создают доп. продажу.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { startTestServer, createClient, setupAdmin } = require('./helpers');

async function prepare() {
  const server = await startTestServer();
  const admin = createClient(server.baseUrl);
  await setupAdmin(admin);
  await admin.login('admin', 'admin-pass-1');
  for (const [login, displayName, role, password] of [
    ['waiter1', 'Официант Иван', 'waiter', 'waiter-pass-1'],
    ['waiter2', 'Официант Пётр', 'waiter', 'waiter-pass-2'],
    ['barista1', 'Бариста Анна', 'barista', 'barista-pass-1'],
    ['barista2', 'Бариста Олег', 'barista', 'barista-pass-2'],
  ]) {
    await admin.call('POST', '/api/staff', { login, displayName, role, password }, 201);
  }

  const catalog = await admin.call('GET', '/api/catalog');
  const find = (name, volumeMl) =>
    catalog.products.find(
      (p) => p.name === name && (volumeMl === undefined || p.volumeMl === volumeMl)
    );

  const clients = {};
  for (const [login, password] of [
    ['waiter1', 'waiter-pass-1'],
    ['waiter2', 'waiter-pass-2'],
    ['barista1', 'barista-pass-1'],
    ['barista2', 'barista-pass-2'],
  ]) {
    clients[login] = createClient(server.baseUrl);
    await clients[login].login(login, password);
  }

  return {
    server,
    admin,
    ...clients,
    cappuccino: find('Капучино', 300), // 230 ₽
    croissant: find('Классический круассан'), // 130 ₽
    blackTea: find('Чёрный чай'), // 260 ₽
    greenTea: find('Зелёный чай'), // 260 ₽
  };
}

/** Позиции заказа из списка товаров (количество 1). */
function lineItems(...products) {
  return products.map((p) => ({ productId: p.id, qty: 1, addonIds: [] }));
}

/* ------------------------------------------------------------------ */
/* §2. Оплата                                                          */
/* ------------------------------------------------------------------ */

test('оплата при оформлении всеми тремя способами: сумма, сотрудник, время', async () => {
  const ctx = await prepare();
  try {
    for (const method of ['cash', 'card', 'sbp']) {
      const order = await ctx.waiter1.call(
        'POST',
        '/api/orders',
        {
          requestId: `pay-${method}`,
          items: lineItems(ctx.croissant),
          paymentMethod: method,
        },
        201
      );
      assert.ok(order.payment, `оплата «${method}» зафиксирована сразу при создании`);
      assert.equal(order.payment.method, method);
      assert.equal(order.payment.amountKopecks, order.totalKopecks, 'оплачена полная сумма');
      assert.equal(order.payment.paidBy.displayName, 'Официант Иван', 'сотрудник зафиксирован');
      assert.ok(order.payment.paidAt, 'дата и время оплаты зафиксированы');

      // Повторная оплата невозможна (частичная и двойная исключены).
      await ctx.waiter1.call('POST', `/api/orders/${order.id}/pay`, { method }, 409);
    }

    // Недопустимый способ оплаты — 400.
    await ctx.waiter1.call(
      'POST',
      '/api/orders',
      { requestId: 'pay-bad-method', items: lineItems(ctx.croissant), paymentMethod: 'invoice' },
      400
    );
  } finally {
    await ctx.server.close();
  }
});

test('неоплаченный заказ не попадает в приготовление', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter1.call(
      'POST',
      '/api/orders',
      { requestId: 'unpaid-1', items: lineItems(ctx.croissant) },
      201
    );
    assert.equal(order.payment, null, 'оплаты пока нет');

    // Взять в приготовление нельзя.
    await ctx.barista1.call('POST', `/api/orders/${order.id}/take`, {}, 409);

    // Бариста не принимает оплату (только официант/админ).
    await ctx.barista1.call('POST', `/api/orders/${order.id}/pay`, { method: 'cash' }, 403);

    // Уведомления баристам без оплаты нет.
    let notes = ctx.server.db.all(
      "SELECT * FROM notifications WHERE order_id = ? AND type = 'new_order'",
      order.id
    );
    assert.equal(notes.length, 0, 'без оплаты бариста не уведомляют');

    // Оплата открывает приготовление и уведомляет бариста.
    const paid = await ctx.waiter1.call('POST', `/api/orders/${order.id}/pay`, { method: 'sbp' });
    assert.equal(paid.payment.method, 'sbp');

    notes = ctx.server.db.all(
      "SELECT * FROM notifications WHERE order_id = ? AND type = 'new_order'",
      order.id
    );
    assert.equal(notes.length, 2, 'после оплаты уведомлен каждый бариста');

    const taken = await ctx.barista1.call('POST', `/api/orders/${order.id}/take`, {});
    assert.equal(taken.status, 'in_progress');
  } finally {
    await ctx.server.close();
  }
});

/* ------------------------------------------------------------------ */
/* §4. Возвраты                                                        */
/* ------------------------------------------------------------------ */

test('отмена оплаченного заказа: полный возврат 100% тем же способом', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter1.call(
      'POST',
      '/api/orders',
      { requestId: 'full-refund-1', items: lineItems(ctx.croissant), paymentMethod: 'card' },
      201
    );

    const cancelled = await ctx.admin.call('POST', `/api/orders/${order.id}/cancel`, {
      reason: 'Клиент отказался',
    });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.refunds.length, 1, 'возврат оформлен');
    const refund = cancelled.refunds[0];
    assert.equal(refund.kind, 'full');
    assert.equal(refund.amountKopecks, order.totalKopecks, 'возврат 100% оплаченной суммы');
    assert.equal(refund.method, 'card', 'возврат тем же способом');
    assert.equal(refund.reason, 'Клиент отказался');
    assert.equal(refund.createdBy.displayName, 'Администратор', 'сотрудник зафиксирован');

    // Повторная отмена невозможна.
    await ctx.admin.call('POST', `/api/orders/${order.id}/cancel`, { reason: 'x' }, 409);

    // Неоплаченный заказ отменяется без возврата.
    const unpaid = await ctx.waiter1.call(
      'POST',
      '/api/orders',
      { requestId: 'full-refund-2', items: lineItems(ctx.croissant) },
      201
    );
    const cancelledUnpaid = await ctx.admin.call('POST', `/api/orders/${unpaid.id}/cancel`, {
      reason: 'Дубль заказа',
    });
    assert.equal(cancelledUnpaid.refunds.length, 0, 'возврата нет — оплаты не было');
  } finally {
    await ctx.server.close();
  }
});

test('возврат стоимости отдельной позиции', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter1.call(
      'POST',
      '/api/orders',
      {
        requestId: 'item-refund-1',
        items: lineItems(ctx.cappuccino, ctx.croissant),
        paymentMethod: 'cash',
      },
      201
    );
    const cappuccinoItem = order.items.find((i) => i.productId === ctx.cappuccino.id);

    // Без указания решения оплаченную позицию не отменить.
    await ctx.waiter1.call(
      'POST',
      `/api/orders/${order.id}/items/${cappuccinoItem.id}/cancel`,
      { reason: 'Нет ингредиента' },
      400
    );

    const after = await ctx.waiter1.call(
      'POST',
      `/api/orders/${order.id}/items/${cappuccinoItem.id}/cancel`,
      { reason: 'Нет молока', resolution: 'refund' }
    );
    assert.equal(after.refunds.length, 1, 'возврат по позиции оформлен');
    const refund = after.refunds[0];
    assert.equal(refund.kind, 'item');
    assert.equal(refund.amountKopecks, cappuccinoItem.lineTotalKopecks, 'полная стоимость позиции');
    assert.equal(refund.method, 'cash', 'возврат тем же способом');
    assert.equal(
      after.totalKopecks,
      ctx.croissant.priceKopecks,
      'сумма заказа уменьшена до стоимости активных позиций'
    );

    // Последнюю активную позицию возвратом не закрыть — только весь заказ.
    const croissantItem = after.items.find((i) => i.status !== 'cancelled');
    await ctx.waiter1.call(
      'POST',
      `/api/orders/${order.id}/items/${croissantItem.id}/cancel`,
      { reason: 'x', resolution: 'refund' },
      409
    );
  } finally {
    await ctx.server.close();
  }
});

/* ------------------------------------------------------------------ */
/* §5. Замены                                                          */
/* ------------------------------------------------------------------ */

test('замена на продукт равной стоимости: без возвратов и доплат', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter1.call(
      'POST',
      '/api/orders',
      {
        requestId: 'replace-equal-1',
        items: lineItems(ctx.blackTea, ctx.croissant),
        paymentMethod: 'card',
      },
      201
    );
    const teaItem = order.items.find((i) => i.productId === ctx.blackTea.id);

    // Замена только с согласия клиента.
    await ctx.waiter1.call(
      'POST',
      `/api/orders/${order.id}/items/${teaItem.id}/cancel`,
      { reason: 'Закончился чёрный чай', resolution: 'replace', replacementProductId: ctx.greenTea.id },
      400
    );

    const after = await ctx.waiter1.call(
      'POST',
      `/api/orders/${order.id}/items/${teaItem.id}/cancel`,
      {
        reason: 'Закончился чёрный чай',
        resolution: 'replace',
        replacementProductId: ctx.greenTea.id,
        clientConsent: true,
      }
    );

    assert.equal(after.replacements.length, 1, 'замена зафиксирована');
    const replacement = after.replacements[0];
    assert.equal(replacement.originalName, 'Чёрный чай');
    assert.equal(replacement.newName, 'Зелёный чай');
    assert.equal(replacement.differenceKopecks, 0, 'цены равны');
    assert.equal(replacement.clientConsented, true, 'согласие клиента зафиксировано');
    assert.equal(replacement.createdBy.displayName, 'Официант Иван');

    assert.equal(after.refunds.length, 0, 'возвратов нет');
    assert.equal(after.payment.amountKopecks, order.totalKopecks, 'оплата не изменилась');
    assert.equal(after.totalKopecks, order.totalKopecks, 'сумма заказа не изменилась');

    // Первоначальная позиция сохранена с пометкой, новая — отдельной строкой.
    const original = after.items.find((i) => i.id === teaItem.id);
    assert.equal(original.status, 'cancelled');
    assert.match(original.cancelReason, /Замена/);
    const replacementItem = after.items.find((i) => i.replacesItemId === teaItem.id);
    assert.ok(replacementItem, 'фактически выданный продукт отражён отдельно');
    assert.equal(replacementItem.nameSnapshot, 'Зелёный чай');
    assert.equal(replacementItem.status, 'pending', 'позиция требует приготовления');
  } finally {
    await ctx.server.close();
  }
});

test('замена на более дорогой продукт: клиент не доплачивает разницу', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter1.call(
      'POST',
      '/api/orders',
      {
        requestId: 'replace-expensive-1',
        items: lineItems(ctx.croissant, ctx.blackTea),
        paymentMethod: 'cash',
      },
      201
    );
    const croissantItem = order.items.find((i) => i.productId === ctx.croissant.id);

    const after = await ctx.waiter1.call(
      'POST',
      `/api/orders/${order.id}/items/${croissantItem.id}/cancel`,
      {
        reason: 'Закончились круассаны',
        resolution: 'replace',
        replacementProductId: ctx.cappuccino.id,
        clientConsent: true,
      }
    );

    assert.equal(after.replacements.length, 1);
    assert.equal(after.replacements[0].differenceKopecks, 10000, 'разница 230 − 130 ₽');
    assert.equal(after.refunds.length, 0, 'доплаты нет — и возврата тоже');
    assert.equal(
      after.payment.amountKopecks,
      order.totalKopecks,
      'сумма оплаты не выросла: разницу несёт кафе'
    );
    assert.equal(
      after.totalKopecks,
      order.totalKopecks,
      'сумма заказа к оплате не изменилась'
    );

    const replacementItem = after.items.find((i) => i.replacesItemId === croissantItem.id);
    assert.equal(replacementItem.lineTotalKopecks, 23000, 'выдан более дорогой продукт');
  } finally {
    await ctx.server.close();
  }
});

test('замена на более дешёвый продукт: разница возвращается автоматически', async () => {
  const ctx = await prepare();
  try {
    const order = await ctx.waiter1.call(
      'POST',
      '/api/orders',
      {
        requestId: 'replace-cheaper-1',
        items: lineItems(ctx.cappuccino, ctx.croissant),
        paymentMethod: 'card',
      },
      201
    );
    const cappuccinoItem = order.items.find((i) => i.productId === ctx.cappuccino.id);

    const after = await ctx.waiter1.call(
      'POST',
      `/api/orders/${order.id}/items/${cappuccinoItem.id}/cancel`,
      {
        reason: 'Нет капучино 300',
        resolution: 'replace',
        replacementProductId: ctx.croissant.id,
        clientConsent: true,
      }
    );

    assert.equal(after.replacements.length, 1);
    assert.equal(after.replacements[0].differenceKopecks, -10000, 'разница 130 − 230 ₽');
    assert.equal(after.refunds.length, 1, 'разница возвращена');
    const refund = after.refunds[0];
    assert.equal(refund.kind, 'difference');
    assert.equal(refund.amountKopecks, 10000, 'возврат ровно разницы');
    assert.equal(refund.method, 'card', 'возврат тем же способом');
    assert.equal(
      after.totalKopecks,
      26000,
      'сумма заказа = стоимость активных позиций (2 × 130 ₽)'
    );
  } finally {
    await ctx.server.close();
  }
});

/* ------------------------------------------------------------------ */
/* §3. Права                                                           */
/* ------------------------------------------------------------------ */

test('права: оплата и возврат/замена у официанта, администратора и бариста', async () => {
  const ctx = await prepare();
  try {
    // Оплатить чужой заказ нельзя, администратор — может.
    const order1 = await ctx.waiter1.call(
      'POST',
      '/api/orders',
      { requestId: 'rights-1', items: lineItems(ctx.croissant) },
      201
    );
    await ctx.waiter2.call('POST', `/api/orders/${order1.id}/pay`, { method: 'cash' }, 403);
    const paidByAdmin = await ctx.admin.call('POST', `/api/orders/${order1.id}/pay`, {
      method: 'cash',
    });
    assert.equal(paidByAdmin.payment.paidBy.displayName, 'Администратор');

    // Посторонний бариста не отменяет позицию чужого заказа.
    const order2 = await ctx.waiter1.call(
      'POST',
      '/api/orders',
      {
        requestId: 'rights-2',
        items: lineItems(ctx.cappuccino, ctx.croissant),
        paymentMethod: 'cash',
      },
      201
    );
    const item2 = order2.items.find((i) => i.productId === ctx.cappuccino.id);
    await ctx.barista2.call(
      'POST',
      `/api/orders/${order2.id}/items/${item2.id}/cancel`,
      { reason: 'x', resolution: 'refund' },
      403
    );

    // Бариста-ответственный может оформить возврат позиции (решение владельца).
    await ctx.barista1.call('POST', `/api/orders/${order2.id}/take`, {});
    const refunded = await ctx.barista1.call(
      'POST',
      `/api/orders/${order2.id}/items/${item2.id}/cancel`,
      { reason: 'Нет молока', resolution: 'refund' }
    );
    assert.equal(refunded.refunds.length, 1, 'бариста оформил возврат');
    assert.equal(refunded.refunds[0].createdBy.displayName, 'Бариста Анна');

    // Администратор может отменить заказ с возвратом по любому заказу.
    const order3 = await ctx.waiter2.call(
      'POST',
      '/api/orders',
      { requestId: 'rights-3', items: lineItems(ctx.croissant), paymentMethod: 'sbp' },
      201
    );
    const cancelled = await ctx.admin.call('POST', `/api/orders/${order3.id}/cancel`, {
      reason: 'Тестовая отмена',
    });
    assert.equal(cancelled.refunds[0].method, 'sbp');
  } finally {
    await ctx.server.close();
  }
});

/* ------------------------------------------------------------------ */
/* §6–§7. Журнал и финансовая статистика                               */
/* ------------------------------------------------------------------ */

test('финансовая статистика и журнал операций', async () => {
  const ctx = await prepare();
  try {
    // 1. Оплачен и отменён (полный возврат): 130 ₽ наличными.
    const o1 = await ctx.waiter1.call(
      'POST',
      '/api/orders',
      { requestId: 'fin-1', items: lineItems(ctx.croissant), paymentMethod: 'cash' },
      201
    );
    await ctx.admin.call('POST', `/api/orders/${o1.id}/cancel`, { reason: 'Клиент отказался' });

    // 2. Оплачен картой, возврат одной позиции: 360 ₽ → возврат 230 ₽.
    const o2 = await ctx.waiter1.call(
      'POST',
      '/api/orders',
      {
        requestId: 'fin-2',
        items: lineItems(ctx.cappuccino, ctx.croissant),
        paymentMethod: 'card',
      },
      201
    );
    const o2Item = o2.items.find((i) => i.productId === ctx.cappuccino.id);
    await ctx.waiter1.call('POST', `/api/orders/${o2.id}/items/${o2Item.id}/cancel`, {
      reason: 'Нет молока',
      resolution: 'refund',
    });

    // 3. Оплачен по СБП, замена позиции (равная цена): 390 ₽.
    const o3 = await ctx.waiter1.call(
      'POST',
      '/api/orders',
      {
        requestId: 'fin-3',
        items: lineItems(ctx.blackTea, ctx.croissant),
        paymentMethod: 'sbp',
      },
      201
    );
    const o3Item = o3.items.find((i) => i.productId === ctx.blackTea.id);
    await ctx.waiter1.call('POST', `/api/orders/${o3.id}/items/${o3Item.id}/cancel`, {
      reason: 'Закончился чёрный чай',
      resolution: 'replace',
      replacementProductId: ctx.greenTea.id,
      clientConsent: true,
    });

    // Финансы видит только администратор.
    await ctx.waiter1.call('GET', '/api/finance', undefined, 403);
    const finance = await ctx.admin.call('GET', '/api/finance');

    assert.equal(finance.stats.paidOrders, 3, 'три оплаченных заказа');
    assert.equal(finance.stats.salesTotalKopecks, 13000 + 36000 + 39000, 'сумма продаж');
    assert.equal(finance.stats.refundsTotalKopecks, 13000 + 23000, 'сумма возвратов');
    assert.equal(finance.stats.netKopecks, 52000, 'выручка = продажи − возвраты');
    assert.equal(finance.stats.fullRefunds, 1, 'один полный возврат');
    assert.equal(finance.stats.itemRefunds, 1, 'один возврат позиции');
    assert.equal(finance.stats.differenceRefunds, 0, 'возвратов разницы нет');
    assert.equal(finance.stats.replacements, 1, 'одна замена');

    const refundReason = finance.stats.refundReasons.find((r) => r.reason === 'Клиент отказался');
    assert.ok(refundReason && refundReason.count === 1, 'причина возврата в статистике');
    assert.equal(finance.stats.replacementReasons.length, 1, 'причина замены в статистике');
    assert.equal(finance.stats.replacementReasons[0].reason, 'Закончился чёрный чай');

    // История операций: 3 оплаты + 2 возврата + 1 замена.
    assert.equal(finance.operations.length, 6, 'все операции в истории');
    const kinds = finance.operations.map((o) => o.kind).sort();
    assert.deepEqual(kinds, ['payment', 'payment', 'payment', 'refund', 'refund', 'replacement']);
    for (const op of finance.operations) {
      assert.ok(op.user, 'операция связана с сотрудником');
      assert.ok(op.at, 'операция связана со временем');
    }

    const replacementOp = finance.operations.find((o) => o.kind === 'replacement');
    assert.equal(replacementOp.originalName, 'Чёрный чай', 'в журнале видно, что заменено');
    assert.equal(replacementOp.newName, 'Зелёный чай', 'в журнале видно, чем заменено');
    assert.equal(replacementOp.differenceKopecks, 0, 'разница зафиксирована');
    assert.equal(replacementOp.clientConsented, true, 'согласие клиента в операции');

    // Операции попали и в общий журнал действий.
    const audit = await ctx.admin.call('GET', '/api/audit');
    const actions = new Set(audit.entries.map((e) => e.action));
    for (const action of [
      'payment_recorded',
      'order_refunded',
      'item_refunded',
      'replacement_recorded',
    ]) {
      assert.ok(actions.has(action), `в журнале есть запись «${action}»`);
    }
  } finally {
    await ctx.server.close();
  }
});
