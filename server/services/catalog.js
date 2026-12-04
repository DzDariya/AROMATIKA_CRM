'use strict';

/**
 * Каталог: категории, товары, добавки.
 * Управление — только администратор (права проверяются на сервере).
 * Изменения каталога не затрагивают оформленные заказы: в заказах
 * хранятся снимки названия и цены.
 */

const { badRequest, notFound, conflict } = require('../lib/http');
const { requireString, optionalInt, asObject } = require('../lib/validate');
const audit = require('./audit');
const { broadcast } = require('./events');

function getCatalog(db) {
  const categories = db.all('SELECT id, name, sort_order, active FROM categories ORDER BY sort_order, id');
  const products = db.all(
    `SELECT id, category_id, name, volume_ml, price_kopecks, active, sort_order
       FROM products ORDER BY category_id, sort_order, id`
  );
  const addons = db.all(
    'SELECT id, name, price_kopecks, active, sort_order FROM addons ORDER BY sort_order, id'
  );
  return {
    categories: categories.map((c) => ({ id: c.id, name: c.name, sortOrder: c.sort_order, active: !!c.active })),
    products: products.map((p) => ({
      id: p.id,
      categoryId: p.category_id,
      name: p.name,
      volumeMl: p.volume_ml,
      priceKopecks: p.price_kopecks,
      active: !!p.active,
      sortOrder: p.sort_order,
    })),
    addons: addons.map((a) => ({
      id: a.id,
      name: a.name,
      priceKopecks: a.price_kopecks,
      active: !!a.active,
      sortOrder: a.sort_order,
    })),
  };
}

function ensureCategory(db, id) {
  const row = db.get('SELECT id FROM categories WHERE id = ?', id);
  if (!row) throw notFound('Категория не найдена');
}

function createCategory(db, user, body) {
  asObject(body);
  const name = requireString(body.name, 'Название', { max: 200 });
  const sortOrder = optionalInt(body.sortOrder, 'Порядок') ?? 0;
  const existing = db.get('SELECT id FROM categories WHERE name = ?', name);
  if (existing) throw conflict('Категория с таким названием уже существует');
  const result = db.run(
    'INSERT INTO categories (name, sort_order, active) VALUES (?, ?, 1)',
    name,
    sortOrder
  );
  const id = Number(result.lastInsertRowid);
  audit.log(db, {
    userId: user.id,
    action: 'category_created',
    entityType: 'category',
    entityId: id,
    details: { name },
  });
  broadcast('catalog_changed');
  return { id, name, sortOrder, active: true };
}

function updateCategory(db, user, id, body) {
  asObject(body);
  const existing = db.get('SELECT * FROM categories WHERE id = ?', id);
  if (!existing) throw notFound('Категория не найдена');

  const name = body.name !== undefined ? requireString(body.name, 'Название', { max: 200 }) : existing.name;
  if (name !== existing.name) {
    const dup = db.get('SELECT id FROM categories WHERE name = ? AND id <> ?', name, id);
    if (dup) throw conflict('Категория с таким названием уже существует');
  }
  const sortOrder = body.sortOrder !== undefined ? optionalInt(body.sortOrder, 'Порядок') : existing.sort_order;
  const active = body.active !== undefined ? (body.active ? 1 : 0) : existing.active;

  if (!active) {
    const used = db.get('SELECT COUNT(*) AS c FROM products WHERE category_id = ?', id);
    if (used && used.c > 0) {
      throw conflict('В категории есть товары: сначала перенесите или отключите их');
    }
  }

  db.run(
    'UPDATE categories SET name = ?, sort_order = ?, active = ? WHERE id = ?',
    name,
    sortOrder ?? 0,
    active,
    id
  );
  audit.log(db, {
    userId: user.id,
    action: 'category_updated',
    entityType: 'category',
    entityId: id,
    details: { name, sortOrder, active: !!active },
  });
  broadcast('catalog_changed');
  return { id, name, sortOrder: sortOrder ?? 0, active: !!active };
}

function createProduct(db, user, body) {
  asObject(body);
  const categoryId = optionalInt(body.categoryId, 'Категория');
  if (!categoryId) throw badRequest('Укажите категорию');
  ensureCategory(db, categoryId);
  const name = requireString(body.name, 'Название', { max: 200 });
  const volumeMl = optionalInt(body.volumeMl, 'Объём', { min: 1, max: 10_000 });
  const priceKopecks = optionalInt(body.priceKopecks, 'Цена');
  if (priceKopecks === null || priceKopecks === undefined) throw badRequest('Укажите цену');
  if (priceKopecks < 0) throw badRequest('Цена не может быть отрицательной');
  const sortOrder = optionalInt(body.sortOrder, 'Порядок') ?? 0;
  const now = new Date().toISOString();
  const result = db.run(
    `INSERT INTO products (category_id, name, volume_ml, price_kopecks, active, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
    categoryId,
    name,
    volumeMl,
    priceKopecks,
    sortOrder,
    now,
    now
  );
  const id = Number(result.lastInsertRowid);
  audit.log(db, {
    userId: user.id,
    action: 'product_created',
    entityType: 'product',
    entityId: id,
    details: { name, priceKopecks, volumeMl },
  });
  broadcast('catalog_changed');
  return { id, categoryId, name, volumeMl, priceKopecks, active: true, sortOrder };
}

function updateProduct(db, user, id, body) {
  asObject(body);
  const existing = db.get('SELECT * FROM products WHERE id = ?', id);
  if (!existing) throw notFound('Товар не найден');

  const categoryId = body.categoryId !== undefined ? optionalInt(body.categoryId, 'Категория') : existing.category_id;
  if (categoryId) ensureCategory(db, categoryId);
  const name = body.name !== undefined ? requireString(body.name, 'Название', { max: 200 }) : existing.name;
  const volumeMl = body.volumeMl !== undefined ? optionalInt(body.volumeMl, 'Объём', { min: 1, max: 10_000 }) : existing.volume_ml;
  const priceKopecks =
    body.priceKopecks !== undefined ? optionalInt(body.priceKopecks, 'Цена') : existing.price_kopecks;
  if (priceKopecks === null || priceKopecks < 0) throw badRequest('Цена не может быть отрицательной');
  const active = body.active !== undefined ? (body.active ? 1 : 0) : existing.active;
  const sortOrder = body.sortOrder !== undefined ? optionalInt(body.sortOrder, 'Порядок') : existing.sort_order;

  db.run(
    `UPDATE products SET category_id = ?, name = ?, volume_ml = ?, price_kopecks = ?,
       active = ?, sort_order = ?, updated_at = ? WHERE id = ?`,
    categoryId,
    name,
    volumeMl,
    priceKopecks,
    active,
    sortOrder ?? 0,
    new Date().toISOString(),
    id
  );
  audit.log(db, {
    userId: user.id,
    action: 'product_updated',
    entityType: 'product',
    entityId: id,
    details: {
      name,
      priceKopecks,
      volumeMl,
      active: !!active,
      priceChanged: priceKopecks !== existing.price_kopecks,
    },
  });
  broadcast('catalog_changed');
  return {
    id,
    categoryId,
    name,
    volumeMl,
    priceKopecks,
    active: !!active,
    sortOrder: sortOrder ?? 0,
  };
}

function createAddon(db, user, body) {
  asObject(body);
  const name = requireString(body.name, 'Название', { max: 200 });
  const priceKopecks = optionalInt(body.priceKopecks, 'Цена');
  if (priceKopecks === null || priceKopecks < 0) throw badRequest('Цена не может быть отрицательной');
  const sortOrder = optionalInt(body.sortOrder, 'Порядок') ?? 0;
  const dup = db.get('SELECT id FROM addons WHERE name = ?', name);
  if (dup) throw conflict('Добавка с таким названием уже существует');
  const now = new Date().toISOString();
  const result = db.run(
    'INSERT INTO addons (name, price_kopecks, active, sort_order, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?)',
    name,
    priceKopecks,
    sortOrder,
    now,
    now
  );
  const id = Number(result.lastInsertRowid);
  audit.log(db, {
    userId: user.id,
    action: 'addon_created',
    entityType: 'addon',
    entityId: id,
    details: { name, priceKopecks },
  });
  broadcast('catalog_changed');
  return { id, name, priceKopecks, active: true, sortOrder };
}

function updateAddon(db, user, id, body) {
  asObject(body);
  const existing = db.get('SELECT * FROM addons WHERE id = ?', id);
  if (!existing) throw notFound('Добавка не найдена');
  const name = body.name !== undefined ? requireString(body.name, 'Название', { max: 200 }) : existing.name;
  if (name !== existing.name) {
    const dup = db.get('SELECT id FROM addons WHERE name = ? AND id <> ?', name, id);
    if (dup) throw conflict('Добавка с таким названием уже существует');
  }
  const priceKopecks =
    body.priceKopecks !== undefined ? optionalInt(body.priceKopecks, 'Цена') : existing.price_kopecks;
  if (priceKopecks === null || priceKopecks < 0) throw badRequest('Цена не может быть отрицательной');
  const active = body.active !== undefined ? (body.active ? 1 : 0) : existing.active;
  const sortOrder = body.sortOrder !== undefined ? optionalInt(body.sortOrder, 'Порядок') : existing.sort_order;

  db.run(
    'UPDATE addons SET name = ?, price_kopecks = ?, active = ?, sort_order = ?, updated_at = ? WHERE id = ?',
    name,
    priceKopecks,
    active,
    sortOrder ?? 0,
    new Date().toISOString(),
    id
  );
  audit.log(db, {
    userId: user.id,
    action: 'addon_updated',
    entityType: 'addon',
    entityId: id,
    details: { name, priceKopecks, active: !!active },
  });
  broadcast('catalog_changed');
  return { id, name, priceKopecks, active: !!active, sortOrder: sortOrder ?? 0 };
}

module.exports = {
  getCatalog,
  createCategory,
  updateCategory,
  createProduct,
  updateProduct,
  createAddon,
  updateAddon,
};
