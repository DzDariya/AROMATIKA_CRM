/**
 * Каталог: категории, товары, добавки. Только администратор.
 * Цены вводятся в рублях и переводятся в копейки.
 */

import { api } from '../api.js';
import { getState, invalidate } from '../store.js';
import { h, clear, toast, modal, fmtMoney } from '../ui.js';

async function getCatalog() {
  let catalog = getState().catalog;
  if (!catalog) {
    catalog = await api.get('/api/catalog');
    getState().catalog = catalog;
  }
  return catalog;
}

function rubToKopecks(value) {
  const n = Number(String(value).replace(',', '.').replace(/[^\d.]/g, ''));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

function kopecksToRub(kopecks) {
  return (kopecks / 100).toFixed(0);
}

async function mutate(fn) {
  try {
    await fn();
    invalidate('catalog');
    return true;
  } catch (err) {
    toast(err.message, 'error');
    return false;
  }
}

export async function render(container) {
  container.appendChild(h('h1', { class: 'page-title', text: 'Каталог' }));
  container.appendChild(
    h('p', {
      class: 'page-subtitle',
      text: 'Изменения каталога не влияют на уже оформленные заказы: в заказах хранятся снимки названия и цены.',
    })
  );
  const root = h('div', {});
  container.appendChild(root);

  async function redraw() {
    const catalog = await getCatalog();
    clear(root);
    renderCategories(root, catalog, redraw);
    renderProducts(root, catalog, redraw);
    renderAddons(root, catalog, redraw);
  }

  await redraw();
}

function renderCategories(root, catalog, redraw) {
  const card = h('div', { class: 'card' }, h('div', { class: 'card-title', text: 'Категории' }));

  const list = h('div', {});
  for (const category of catalog.categories) {
    const nameInput = h('input', { value: category.name, style: 'min-height:36px;padding:4px 8px;' });
    list.appendChild(
      h(
        'div',
        { class: 'spread mt-8' },
        h('div', { class: 'row' }, nameInput,
          h('span', { class: 'small muted', text: category.active ? 'активна' : 'отключена' })),
        h(
          'div',
          { class: 'row' },
          h('button', {
            class: 'btn btn-small',
            text: 'Сохранить',
            onClick: async () => {
              const ok = await mutate(() =>
                api.patch(`/api/catalog/categories/${category.id}`, { name: nameInput.value })
              );
              if (ok) {
                toast('Категория обновлена', 'success');
                await redraw();
              }
            },
          }),
          h('button', {
            class: 'btn btn-small',
            text: category.active ? 'Отключить' : 'Включить',
            onClick: async () => {
              const ok = await mutate(() =>
                api.patch(`/api/catalog/categories/${category.id}`, { active: !category.active })
              );
              if (ok) {
                toast(category.active ? 'Категория отключена' : 'Категория включена', 'success');
                await redraw();
              }
            },
          })
        )
      )
    );
  }
  card.appendChild(list);

  const newInput = h('input', { placeholder: 'Название новой категории', style: 'min-height:36px;padding:4px 8px;' });
  card.appendChild(
    h(
      'div',
      { class: 'row mt-12' },
      newInput,
      h('button', {
        class: 'btn btn-small btn-primary',
        text: 'Добавить категорию',
        onClick: async () => {
          if (!newInput.value.trim()) return;
          const ok = await mutate(() =>
            api.post('/api/catalog/categories', { name: newInput.value.trim() })
          );
          if (ok) {
            toast('Категория добавлена', 'success');
            await redraw();
          }
        },
      })
    )
  );
  root.appendChild(card);
}

async function productModal(existing, category) {
  const result = await modal({
    title: existing ? 'Редактировать товар' : 'Новый товар',
    confirmLabel: existing ? 'Сохранить' : 'Добавить',
    fields: [
      { name: 'name', label: 'Название', required: true, value: existing ? existing.name : '' },
      { name: 'volume', label: 'Объём (мл, пусто если не применимо)', value: existing && existing.volumeMl ? String(existing.volumeMl) : '' },
      { name: 'price', label: 'Цена, ₽', required: true, type: 'text', value: existing ? kopecksToRub(existing.priceKopecks) : '' },
    ],
  });
  if (!result) return null;
  const priceKopecks = rubToKopecks(result.price);
  if (priceKopecks === null) {
    toast('Укажите корректную цену', 'error');
    return null;
  }
  const volume = result.volume.trim() ? Number.parseInt(result.volume, 10) : null;
  if (result.volume.trim() && !Number.isInteger(volume)) {
    toast('Объём должен быть числом', 'error');
    return null;
  }
  return {
    categoryId: category.id,
    name: result.name,
    volumeMl: volume,
    priceKopecks,
  };
}

function renderProducts(root, catalog, redraw) {
  const card = h('div', { class: 'card' }, h('div', { class: 'card-title', text: 'Товары' }));

  for (const category of catalog.categories) {
    const products = catalog.products.filter((p) => p.categoryId === category.id);
    if (products.length === 0) continue;

    card.appendChild(h('div', { class: 'bold mt-12', text: category.name }));
    const table = h('table', { class: 'data' });
    table.appendChild(
      h(
        'thead',
        {},
        h('tr', {},
          h('th', { text: 'Название' }),
          h('th', { text: 'Объём' }),
          h('th', { text: 'Цена' }),
          h('th', { text: 'Статус' }),
          h('th', { text: 'Действия' }))
      )
    );
    const tbody = h('tbody', {});
    for (const product of products) {
      tbody.appendChild(
        h(
          'tr',
          {},
          h('td', { text: product.name }),
          h('td', { text: product.volumeMl ? `${product.volumeMl} мл` : '—' }),
          h('td', { text: fmtMoney(product.priceKopecks) }),
          h('td', {}, h('span', { class: `status ${product.active ? 'status-ready_for_pickup' : 'status-cancelled'}`, text: product.active ? 'В продаже' : 'Отключён' })),
          h(
            'td',
            {},
            h(
              'div',
              { class: 'row' },
              h('button', {
                class: 'btn btn-small',
                text: 'Изменить',
                onClick: async () => {
                  const payload = await productModal(product, category);
                  if (!payload) return;
                  const ok = await mutate(() =>
                    api.patch(`/api/catalog/products/${product.id}`, payload)
                  );
                  if (ok) {
                    toast('Товар обновлён', 'success');
                    await redraw();
                  }
                },
              }),
              h('button', {
                class: 'btn btn-small',
                text: product.active ? 'Отключить' : 'Включить',
                onClick: async () => {
                  const ok = await mutate(() =>
                    api.patch(`/api/catalog/products/${product.id}`, { active: !product.active })
                  );
                  if (ok) {
                    toast(product.active ? 'Товар отключён из продажи' : 'Товар включён', 'success');
                    await redraw();
                  }
                },
              })
            )
          )
        )
      );
    }
    table.appendChild(tbody);
    card.appendChild(h('div', { class: 'table-wrap' }, table));

    card.appendChild(
      h(
        'div',
        { class: 'row mt-8' },
        h('button', {
          class: 'btn btn-small',
          text: `+ Товар в «${category.name}»`,
          onClick: async () => {
            const payload = await productModal(null, category);
            if (!payload) return;
            const ok = await mutate(() => api.post('/api/catalog/products', payload));
            if (ok) {
              toast('Товар добавлен', 'success');
              await redraw();
            }
          },
        })
      )
    );
  }

  root.appendChild(card);
}

async function addonModal(existing) {
  const result = await modal({
    title: existing ? 'Редактировать добавку' : 'Новая добавка',
    confirmLabel: existing ? 'Сохранить' : 'Добавить',
    fields: [
      { name: 'name', label: 'Название', required: true, value: existing ? existing.name : '' },
      { name: 'price', label: 'Цена, ₽', required: true, value: existing ? kopecksToRub(existing.priceKopecks) : '' },
    ],
  });
  if (!result) return null;
  const priceKopecks = rubToKopecks(result.price);
  if (priceKopecks === null) {
    toast('Укажите корректную цену', 'error');
    return null;
  }
  return { name: result.name, priceKopecks };
}

function renderAddons(root, catalog, redraw) {
  const card = h('div', { class: 'card' }, h('div', { class: 'card-title', text: 'Добавки' }));
  card.appendChild(
    h('div', {
      class: 'field-hint',
      text: 'В MVP добавки доступны к любой позиции; ограничения совместимости можно добавить позднее.',
    })
  );

  for (const addon of catalog.addons) {
    card.appendChild(
      h(
        'div',
        { class: 'spread mt-8' },
        h('span', {}, h('b', { text: addon.name }), h('span', { class: 'muted', text: ` — ${fmtMoney(addon.priceKopecks)}` })),
        h(
          'div',
          { class: 'row' },
          h('button', {
            class: 'btn btn-small',
            text: 'Изменить',
            onClick: async () => {
              const payload = await addonModal(addon);
              if (!payload) return;
              const ok = await mutate(() => api.patch(`/api/catalog/addons/${addon.id}`, payload));
              if (ok) {
                toast('Добавка обновлена', 'success');
                await redraw();
              }
            },
          }),
          h('button', {
            class: 'btn btn-small',
            text: addon.active ? 'Отключить' : 'Включить',
            onClick: async () => {
              const ok = await mutate(() =>
                api.patch(`/api/catalog/addons/${addon.id}`, { active: !addon.active })
              );
              if (ok) {
                toast(addon.active ? 'Добавка отключена' : 'Добавка включена', 'success');
                await redraw();
              }
            },
          })
        )
      )
    );
  }

  const newInput = h('input', { placeholder: 'Название новой добавки', style: 'min-height:36px;padding:4px 8px;' });
  const priceInput = h('input', { placeholder: 'Цена, ₽', style: 'min-height:36px;padding:4px 8px;width:110px;' });
  card.appendChild(
    h(
      'div',
      { class: 'row mt-12' },
      newInput,
      priceInput,
      h('button', {
        class: 'btn btn-small btn-primary',
        text: 'Добавить добавку',
        onClick: async () => {
          const priceKopecks = rubToKopecks(priceInput.value);
          if (!newInput.value.trim() || priceKopecks === null) {
            toast('Укажите название и цену', 'error');
            return;
          }
          const ok = await mutate(() =>
            api.post('/api/catalog/addons', { name: newInput.value.trim(), priceKopecks })
          );
          if (ok) {
            toast('Добавка добавлена', 'success');
            await redraw();
          }
        },
      })
    )
  );
  root.appendChild(card);
}

export async function refresh(container) {
  invalidate('catalog');
  const scroll = window.scrollY;
  clear(container);
  await render(container);
  window.scrollTo(0, scroll);
}
