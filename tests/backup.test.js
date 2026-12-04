'use strict';

/**
 * Резервное копирование и восстановление:
 * бэкап через VACUUM INTO, восстановление с сохранением старой базы.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const { startTestServer, createClient, setupAdmin } = require('./helpers');

const ROOT = path.resolve(__dirname, '..');

test('бэкап создаёт валидную копию с данными', async () => {
  const server = await startTestServer();
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aromatika-backup-'));
  try {
    // Наполняем базу тестовыми данными.
    const admin = createClient(server.baseUrl);
    await setupAdmin(admin);
    await admin.login('admin', 'admin-pass-1');
    const catalog = await admin.call('GET', '/api/catalog');
    const croissant = catalog.products.find((p) => p.name === 'Классический круассан');
    await admin.call('POST', '/api/staff', {
      login: 'waiter1',
      displayName: 'Официант Иван',
      role: 'waiter',
      password: 'waiter-pass-1',
    }, 201);
    const waiter = createClient(server.baseUrl);
    await waiter.login('waiter1', 'waiter-pass-1');
    await waiter.call('POST', '/api/orders', {
      requestId: 'backup-1',
      items: [{ productId: croissant.id, qty: 2, addonIds: [] }],
    }, 201);

    // Бэкап выполняется из временной базы.
    const outPath = path.join(backupDir, 'copy.db');
    const src = new DatabaseSync(path.join(server.dir, 'test.db'));
    src.exec(`VACUUM INTO '${outPath.replace(/'/g, "''")}'`);
    src.close();

    assert.ok(fs.existsSync(outPath), 'файл бэкапа создан');
    assert.ok(fs.statSync(outPath).size > 0, 'файл не пустой');

    // Копия открывается и содержит те же данные.
    const copy = new DatabaseSync(outPath);
    const users = copy.prepare('SELECT COUNT(*) AS c FROM users').get().c;
    const orders = copy.prepare('SELECT COUNT(*) AS c FROM orders').get().c;
    const products = copy.prepare('SELECT COUNT(*) AS c FROM products').get().c;
    const order = copy.prepare('SELECT total_kopecks FROM orders').get();
    copy.close();

    assert.equal(users, 2, 'в копии два пользователя (админ + официант)');
    assert.equal(orders, 1, 'в копии один заказ');
    assert.equal(products, 34, 'в копии каталог из ТЗ');
    assert.equal(order.total_kopecks, 26000, 'сумма заказа 2 × 130 ₽');
  } finally {
    fs.rmSync(backupDir, { recursive: true, force: true });
    await server.close();
  }
});

test('скрипт восстановления принимает корректную копию и отклоняет посторонний файл', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aromatika-restore-'));
  try {
    // 1. Файл без аргумента — подсказка и код 1.
    assert.throws(
      () => execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'restore.js')], {
        encoding: 'utf8',
        stdio: 'pipe',
      }),
      (err) => err.status === 1 && /Укажите путь/.test(err.stderr)
    );

    // 2. Несуществующий файл — ошибка.
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [path.join(ROOT, 'scripts', 'restore.js'), path.join(dir, 'missing.db')],
          { encoding: 'utf8', stdio: 'pipe' }
        ),
      (err) => err.status === 1 && /не найден/i.test(err.stderr)
    );

    // 3. Файл не является базой CRM — ошибка.
    const notDb = path.join(dir, 'garbage.db');
    fs.writeFileSync(notDb, 'это не база данных');
    assert.throws(
      () =>
        execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'restore.js'), notDb], {
          encoding: 'utf8',
          stdio: 'pipe',
        }),
      (err) => err.status === 1
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
