'use strict';

/**
 * Начальное заполнение каталога строго по данным ТЗ (Тz_CRM.md, раздел 4).
 * Заполняется только пустой каталог; повторный запуск ничего не меняет.
 * Демонстрационные позиции из базы знаний бота не добавляются.
 * Неподтверждённые составы, аллергены и вкусовые описания не переносятся.
 */

const now = () => new Date().toISOString();

/** Категории и позиции ТЗ. Цены указаны в рублях, в БД — копейки. */
const CATALOG = [
  {
    name: 'Классический кофе',
    products: [
      { name: 'Эспрессо', volumeMl: 30, priceRub: 120 },
      { name: 'Двойной эспрессо', volumeMl: 60, priceRub: 170 },
      { name: 'Американо', volumeMl: 200, priceRub: 150 },
      { name: 'Американо', volumeMl: 300, priceRub: 190 },
      { name: 'Капучино', volumeMl: 200, priceRub: 180 },
      { name: 'Капучино', volumeMl: 300, priceRub: 230 },
      { name: 'Капучино', volumeMl: 400, priceRub: 280 },
      { name: 'Латте', volumeMl: 300, priceRub: 240 },
      { name: 'Латте', volumeMl: 400, priceRub: 290 },
      { name: 'Флэт уайт', volumeMl: 200, priceRub: 220 },
      { name: 'Раф классический', volumeMl: 300, priceRub: 270 },
    ],
  },
  {
    name: 'Авторский кофе',
    products: [
      { name: 'VELVET (ванильный раф)', volumeMl: 300, priceRub: 290 },
      { name: 'BLUSH (малиновый раф)', volumeMl: 300, priceRub: 300 },
      { name: 'SAGE (фисташковый латте)', volumeMl: 300, priceRub: 290 },
      { name: 'Раф «Цитрус и лаванда»', volumeMl: 300, priceRub: 310 },
      { name: 'Латте «Солёная карамель»', volumeMl: 300, priceRub: 290 },
    ],
  },
  {
    name: 'Другие горячие напитки',
    products: [
      { name: 'Матча латте', volumeMl: 300, priceRub: 280 },
      { name: 'Какао с маршмеллоу', volumeMl: 300, priceRub: 220 },
      { name: 'Чёрный чай', volumeMl: 500, priceRub: 260 },
      { name: 'Зелёный чай', volumeMl: 500, priceRub: 260 },
      { name: 'Жасминовый чай', volumeMl: 500, priceRub: 260 },
      { name: 'Ягодный чай', volumeMl: 500, priceRub: 260 },
    ],
  },
  {
    name: 'Сытные закуски',
    products: [
      { name: 'Круассан с лососем', volumeMl: null, priceRub: 380 },
      { name: 'Чиабатта с курицей', volumeMl: null, priceRub: 320 },
      { name: 'Сэндвич с ветчиной и сыром', volumeMl: null, priceRub: 240 },
      { name: 'Тост с авокадо', volumeMl: null, priceRub: 290 },
    ],
  },
  {
    name: 'Десерты и выпечка',
    products: [
      { name: 'Классический круассан', volumeMl: null, priceRub: 130 },
      { name: 'Миндальный круассан', volumeMl: null, priceRub: 210 },
      { name: 'Чизкейк «Нью-Йорк»', volumeMl: null, priceRub: 260 },
      { name: 'Торт «Эстерхази»', volumeMl: null, priceRub: 280 },
      { name: 'Морковный торт', volumeMl: null, priceRub: 280 },
      { name: 'Пирожное «Картошка»', volumeMl: null, priceRub: 140 },
      { name: 'Ассорти макарон, 1 шт.', volumeMl: null, priceRub: 90 },
      { name: 'Печенье с шоколадом', volumeMl: null, priceRub: 110 },
    ],
  },
];

const ADDONS = [
  { name: 'Сиропы', priceRub: 40 },
  { name: 'Кокосовое молоко', priceRub: 60 },
  { name: 'Миндальное молоко', priceRub: 60 },
  { name: 'Овсяное молоко', priceRub: 60 },
  { name: 'Декаф для классического кофе', priceRub: 50 },
];

/** Заполнить каталог, если он пуст. Возвращает количество созданных строк. */
function seedCatalog(db) {
  const existing = db.get('SELECT COUNT(*) AS c FROM categories');
  if (existing && existing.c > 0) {
    return { categories: 0, products: 0, addons: 0, skipped: true };
  }

  const timestamp = now();
  let categories = 0;
  let products = 0;
  let addons = 0;

  db.transactionSync((tx) => {
    CATALOG.forEach((category, categoryIndex) => {
      const catResult = tx.run(
        'INSERT INTO categories (name, sort_order, active) VALUES (?, ?, 1)',
        category.name,
        categoryIndex
      );
      categories += 1;
      const categoryId = Number(catResult.lastInsertRowid);

      category.products.forEach((product, productIndex) => {
        tx.run(
          `INSERT INTO products
             (category_id, name, volume_ml, price_kopecks, active, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
          categoryId,
          product.name,
          product.volumeMl,
          product.priceRub * 100,
          productIndex,
          timestamp,
          timestamp
        );
        products += 1;
      });
    });

    ADDONS.forEach((addon, addonIndex) => {
      tx.run(
        `INSERT INTO addons (name, price_kopecks, active, sort_order, created_at, updated_at)
         VALUES (?, ?, 1, ?, ?, ?)`,
        addon.name,
        addon.priceRub * 100,
        addonIndex,
        timestamp,
        timestamp
      );
      addons += 1;
    });
  });

  return { categories, products, addons, skipped: false };
}

module.exports = { seedCatalog, CATALOG, ADDONS };
