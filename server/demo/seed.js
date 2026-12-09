'use strict';

/**
 * Демо-наполнение публичной версии CRM (DEMO_MODE=true).
 *
 * Сервер вызывает этот модуль после старта на СВЕЖЕЙ базе: создаются
 * гостевые сотрудники, заказы во всех статусах, оплаты и возврат —
 * чтобы демонстрация не открывалась пустой страницей.
 *
 * Наполнение идёт через штатный HTTP-API, а не прямой записью в базу:
 * так соблюдаются все правила бизнес-логики (оплата до приготовления,
 * разрешённые переходы статусов, роли) — ровно как при работе людей.
 *
 * Данные учебные и вымышленные; при каждом деплое база создаётся
 * заново, и наполнение выполняется снова.
 */

const logger = require('../lib/logger');

/** HTTP-клиент с cookie-банкой и CSRF — как тестовый helpers.createClient. */
function makeClient(baseUrl) {
  const cookies = new Map();
  let csrf = null;

  async function raw(method, path, body) {
    const headers = {};
    if (csrf) headers['X-CSRF-Token'] = csrf;
    if (cookies.size > 0) {
      headers.Cookie = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const res = await fetch(baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const setCookies =
      typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const raw of setCookies) {
      const [pair] = raw.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = decodeURIComponent(pair.slice(i + 1).trim());
      if (value) cookies.set(name, value);
      else cookies.delete(name);
    }

    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const message = data && data.error ? data.error : JSON.stringify(data);
      throw new Error(`${method} ${path} -> ${res.status}: ${message}`);
    }
    return data;
  }

  async function login(login, password) {
    cookies.clear();
    csrf = null;
    const data = await raw('POST', '/api/login', { login, password });
    csrf = data.csrfToken;
    return data.user;
  }

  return { raw, login };
}

/** Найти товар в каталоге: по названию и объёму, иначе по названию. */
function findProduct(products, name, volumeMl) {
  const byName = products.filter((p) => p.name === name && p.active);
  if (byName.length === 0) return null;
  if (volumeMl !== undefined && volumeMl !== null) {
    const exact = byName.find((p) => p.volumeMl === volumeMl);
    if (exact) return exact;
  }
  return byName[0];
}

/**
 * Учебный сценарий заказов: разные форматы, оплаты и статусы,
 * чтобы на странице сразу были видны все разделы системы.
 * Порядок = порядок создания (и номера заказов).
 */
const ORDER_SCRIPT = [
  {
    final: 'issued',
    serviceFormat: 'hall',
    paymentMethod: 'card',
    note: 'Столик у окна, без сахара',
    items: [
      { name: 'Капучино', volumeMl: 300, qty: 1 },
      { name: 'Круассан с лососем', qty: 1 },
    ],
  },
  {
    final: 'issued',
    serviceFormat: 'takeaway',
    paymentMethod: 'cash',
    note: null,
    items: [
      { name: 'Американо', volumeMl: 300, qty: 2 },
      { name: 'Тост с авокадо', qty: 1 },
    ],
  },
  {
    final: 'ready_for_pickup',
    serviceFormat: 'takeaway',
    paymentMethod: 'sbp',
    note: 'Заберёт через 10 минут',
    items: [
      { name: 'Латте', volumeMl: 300, qty: 1 },
      { name: 'Сэндвич с ветчиной и сыром', qty: 1 },
    ],
  },
  {
    final: 'awaiting_assembly',
    serviceFormat: 'hall',
    paymentMethod: 'card',
    note: null,
    items: [
      { name: 'Эспрессо', volumeMl: 30, qty: 2 },
      { name: 'Зелёный чай', qty: 1 },
    ],
  },
  {
    final: 'awaiting_assembly',
    serviceFormat: 'hall',
    paymentMethod: 'card',
    note: 'Молоко безлактозное',
    items: [{ name: 'Раф классический', volumeMl: 300, qty: 1 }],
  },
  {
    final: 'in_progress',
    serviceFormat: 'hall',
    paymentMethod: 'card',
    note: null,
    items: [
      { name: 'Капучино', volumeMl: 400, qty: 1 },
      { name: 'Какао с маршмеллоу', qty: 1 },
    ],
  },
  {
    final: 'new',
    serviceFormat: 'takeaway',
    paymentMethod: 'card',
    note: 'Позвонить, когда будет готово',
    items: [{ name: 'Латте', volumeMl: 400, qty: 1 }],
  },
  {
    final: 'cancelled',
    serviceFormat: 'hall',
    paymentMethod: 'card',
    reason: 'Клиент отказался до начала приготовления',
    items: [{ name: 'Чёрный чай', qty: 1 }],
  },
];

/** Пройти путь позиции: назначить, начать, закончить. */
async function driveItems(client, orderId, items, assigneeId, upTo) {
  for (const item of items) {
    await client.raw('POST', `/api/orders/${orderId}/items/${item.id}/assign`, {
      assigneeId,
    });
  }
  if (upTo === 'pending') return;
  for (const item of items) {
    await client.raw('POST', `/api/orders/${orderId}/items/${item.id}/status`, {
      status: 'in_progress',
    });
  }
  if (upTo === 'in_progress') return;
  for (const item of items) {
    await client.raw('POST', `/api/orders/${orderId}/items/${item.id}/status`, {
      status: 'ready',
    });
  }
}

/**
 * Наполнить свежую базу демо-данными.
 * @param {{baseUrl: string, login: string, password: string}} options
 * @returns {Promise<{skipped?: boolean, orders?: number, users?: number}>}
 */
async function seedDemo({ baseUrl, login, password }) {
  const system = makeClient(baseUrl);

  const status = await system.raw('GET', '/api/setup/status');
  if (!status.needsSetup) {
    return { skipped: true, reason: 'в базе уже есть сотрудники' };
  }

  // 1. Первый администратор — он же «гостевой» вход публичного демо.
  await system.raw('POST', '/api/setup', {
    login,
    displayName: 'Администратор (демо)',
    password,
  });
  await system.login(login, password);

  // 2. Гостевые сотрудники: официант и бариста, чтобы разделы
  //    «Сотрудники», назначения и очередь выглядели по-настоящему.
  const anna = await system.raw('POST', '/api/staff', {
    login: 'anna',
    displayName: 'Анна',
    role: 'waiter',
    password,
  });
  const igor = await system.raw('POST', '/api/staff', {
    login: 'igor',
    displayName: 'Игорь',
    role: 'barista',
    password,
  });

  // 3. Каталог наполняется при старте сервера — берём из него товары.
  const catalog = await system.raw('GET', '/api/catalog');
  const products = catalog.products;
  const addon = catalog.addons.find((a) => a.active) || null;

  const waiter = makeClient(baseUrl);
  await waiter.login('anna', password);
  const barista = makeClient(baseUrl);
  await barista.login('igor', password);

  let created = 0;
  for (const [index, script] of ORDER_SCRIPT.entries()) {
    const items = script.items
      .map((want) => {
        const product = findProduct(products, want.name, want.volumeMl);
        if (!product) return null;
        return { productId: product.id, qty: want.qty, addonIds: addon ? [addon.id] : [] };
      })
      .filter(Boolean);
    if (items.length === 0) {
      logger.warn('Демо-заказ пропущен: товары из сценария не найдены в каталоге', {
        index: index + 1,
      });
      continue;
    }

    // Оплата при оформлении — без неё заказ нельзя взять в работу.
    const order = await system.raw('POST', '/api/orders', {
      items,
      serviceFormat: script.serviceFormat,
      paymentMethod: script.paymentMethod,
      note: script.note,
      requestId: `demo-order-${index + 1}`,
    });
    created += 1;

    if (script.final === 'new') continue;

    if (script.final === 'cancelled') {
      // Отмена возвращает оплаченное тем же способом (ТЗ §4).
      await system.raw('POST', `/api/orders/${order.id}/cancel`, { reason: script.reason });
      continue;
    }

    // Взятие и приготовление — бариста; выдача — официант.
    await barista.raw('POST', `/api/orders/${order.id}/take`, { assigneeId: igor.id });
    const detail = await system.raw('GET', `/api/orders/${order.id}`);

    await driveItems(barista, order.id, detail.items, igor.id, script.final);

    if (script.final === 'ready_for_pickup' || script.final === 'issued') {
      await barista.raw('POST', `/api/orders/${order.id}/assemble`, {});
    }
    if (script.final === 'issued') {
      await waiter.raw('POST', `/api/orders/${order.id}/issue`, {});
    }
  }

  logger.info('Демо-данные созданы', { orders: created, users: 3 });
  return { orders: created, users: 3 };
}

module.exports = { seedDemo };
