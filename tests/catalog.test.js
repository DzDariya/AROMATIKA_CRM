'use strict';

/**
 * Каталог: состав по ТЗ, цены в копейках, идемпотентность сида,
 * права на редактирование.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { startTestServer, createClient, setupAdmin } = require('./helpers');
const { CATALOG, ADDONS } = require('../server/db/seed');

test('каталог содержит ровно 5 категорий, 34 товара и 5 добавок из ТЗ', async () => {
  const server = await startTestServer();
  try {
    const client = createClient(server.baseUrl);
    await setupAdmin(client);
    await client.login('admin', 'admin-pass-1');

    const catalog = await client.call('GET', '/api/catalog');
    assert.equal(catalog.categories.length, 5, 'категорий должно быть 5');
    assert.equal(catalog.products.length, 34, 'товаров должно быть 34');
    assert.equal(catalog.addons.length, 5, 'добавок должно быть 5');

    // Каждая позиция ТЗ присутствует с ценой в копейках.
    for (const category of CATALOG) {
      for (const product of category.products) {
        const found = catalog.products.find(
          (p) => p.name === product.name && p.volumeMl === product.volumeMl
        );
        assert.ok(found, `нет товара «${product.name}» (${product.volumeMl} мл)`);
        assert.equal(found.priceKopecks, product.priceRub * 100, `цена «${product.name}»`);
      }
    }
    for (const addon of ADDONS) {
      const found = catalog.addons.find((a) => a.name === addon.name);
      assert.ok(found, `нет добавки «${addon.name}»`);
      assert.equal(found.priceKopecks, addon.priceRub * 100, `цена добавки «${addon.name}»`);
    }
  } finally {
    await server.close();
  }
});

test('сид идемпотентен: повторный запуск не добавляет позиции', async () => {
  const server = await startTestServer();
  try {
    const { seedCatalog } = require('../server/db/seed');
    const again = seedCatalog(server.db);
    assert.equal(again.skipped, true, 'сид должен пропустить непустой каталог');
    assert.equal(again.categories, 0);

    const counts = server.db.get(
      `SELECT (SELECT COUNT(*) FROM categories) AS c,
              (SELECT COUNT(*) FROM products) AS p,
              (SELECT COUNT(*) FROM addons) AS a`
    );
    assert.equal(counts.c, 5, 'категорий 5');
    assert.equal(counts.p, 34, 'товаров 34');
    assert.equal(counts.a, 5, 'добавок 5');
  } finally {
    await server.close();
  }
});

test('демонстрационные позиции из базы знаний бота отсутствуют', async () => {
  const server = await startTestServer();
  try {
    const rows = server.db.all('SELECT name FROM products');
    const names = rows.map((r) => r.name);
    // Позиции, которых нет в ТЗ (демо-каталог бота).
    for (const demo of ['Холодный кофе', 'Горячий шоколад', 'Брауни', 'Комбо']) {
      assert.ok(!names.includes(demo), `демо-позиция «${demo}» не должна попасть в каталог`);
    }
  } finally {
    await server.close();
  }
});

test('редактирование каталога доступно только администратору', async () => {
  const server = await startTestServer();
  try {
    const admin = createClient(server.baseUrl);
    await setupAdmin(admin);
    await admin.login('admin', 'admin-pass-1');

    const staff = await admin.call('POST', '/api/staff', {
      login: 'barista1',
      displayName: 'Бариста Анна',
      role: 'barista',
      password: 'barista-pass-1',
    }, 201);
    assert.equal(staff.role, 'barista');

    const barista = createClient(server.baseUrl);
    await barista.login('barista1', 'barista-pass-1');

    await barista.call(
      'POST',
      '/api/catalog/products',
      { categoryId: 1, name: 'Неверный товар', priceKopecks: 100 },
      403
    );
    await barista.call('PATCH', '/api/catalog/products/1', { priceKopecks: 1 }, 403);

    // Администратор может.
    const updated = await admin.call('PATCH', '/api/catalog/products/1', { priceKopecks: 15000 });
    assert.equal(updated.priceKopecks, 15000);
  } finally {
    await server.close();
  }
});
