/**
 * Оформление нового заказа и редактирование до взятия в работу.
 * Суммы рассчитываются сервером: клиент отправляет только выбор
 * товаров, количества и добавок.
 */

import { api } from '../api.js';
import { getState, invalidate } from '../store.js';
import { h, clear, toast, navigate, fmtMoney } from '../ui.js';

let cart = []; // [{ productId, qty, addonIds:Set }]
let note = '';
let serviceFormat = 'hall'; // 'hall' — в зале, 'takeaway' — с собой
let paymentMethod = 'cash'; // 'cash' | 'card' | 'sbp' — оплата при оформлении
let activeCategory = null;
let requestId = null;
let submitting = false;
let editingOrderId = null;
let loadedEditId = null; // для какой заказа загружен состав (защита правок от SSE-перерисовки)

function newRequestId() {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function getCatalog() {
  let catalog = getState().catalog;
  if (!catalog) {
    catalog = await api.get('/api/catalog');
    getState().catalog = catalog;
  }
  return catalog;
}

export async function render(container, params) {
  editingOrderId = params && params.id ? Number(params.id) : null;

  const catalog = await getCatalog();

  if (editingOrderId) {
    if (loadedEditId !== editingOrderId) {
      const order = await api.get(`/api/orders/${editingOrderId}`);
      if (order.status !== 'new') {
        toast('Изменять состав можно только до взятия заказа в работу', 'error');
        navigate(`#/order/${editingOrderId}`);
        return;
      }
      if (order.payment) {
        toast('Состав оплаченного заказа изменить нельзя: сумма уже зафиксирована', 'error');
        navigate(`#/order/${editingOrderId}`);
        return;
      }
      cart = order.items.map((item) => ({
        productId: item.productId,
        qty: item.qty,
        addonIds: new Set(
          (item.addons || [])
            .map((a) => {
              const found = catalog.addons.find((x) => x.name === a.nameSnapshot);
              return found ? found.id : null;
            })
            .filter((x) => x !== null)
        ),
      }));
      note = order.note || '';
      serviceFormat = order.serviceFormat || 'hall';
      loadedEditId = editingOrderId;
    }
  } else if (loadedEditId !== null) {
    // Переход из режима редактирования в создание — начинаем чисто.
    cart = [];
    note = '';
    serviceFormat = 'hall';
    paymentMethod = 'cash';
    requestId = newRequestId();
    loadedEditId = null;
  } else if (!requestId) {
    requestId = newRequestId();
  }

  const productsById = new Map(catalog.products.map((p) => [p.id, p]));
  const categories = catalog.categories.filter(
    (c) => c.active && catalog.products.some((p) => p.categoryId === c.id && p.active)
  );
  if (!activeCategory || !categories.some((c) => c.id === activeCategory)) {
    activeCategory = categories.length ? categories[0].id : null;
  }

  const cartWrap = h('div', {});
  const catalogWrap = h('div', {});

  function lineProduct(line) {
    return productsById.get(line.productId);
  }

  function lineTotal(line) {
    const product = lineProduct(line);
    const unit = product ? product.priceKopecks : 0;
    const addonSum = [...line.addonIds].reduce((sum, id) => {
      const addon = catalog.addons.find((a) => a.id === id);
      return sum + (addon ? addon.priceKopecks : 0);
    }, 0);
    return (unit + addonSum) * line.qty;
  }

  function totalSum() {
    return cart.reduce((sum, line) => sum + lineTotal(line), 0);
  }

  function renderCart() {
    clear(cartWrap);
    cartWrap.appendChild(h('div', { class: 'card-title', text: editingOrderId ? 'Состав заказа' : 'Корзина' }));

    if (cart.length === 0) {
      cartWrap.appendChild(h('div', { class: 'muted small', text: 'Выберите товары слева' }));
    }

    cart.forEach((line, index) => {
      const product = lineProduct(line);
      const lineNode = h('div', { class: 'cart-line' });
      lineNode.appendChild(
        h(
          'div',
          { class: 'cart-line-top' },
          h(
            'div',
            {},
            h('div', { class: 'cart-line-name', text: product ? product.name : (line.nameSnapshot || 'Товар') }),
            h('div', { class: 'muted small', text: fmtMoney(lineTotal(line)) })
          ),
          h(
            'div',
            { class: 'qty-controls' },
            h('button', {
              class: 'qty-btn',
              text: '−',
              'aria-label': 'Уменьшить',
              onClick: () => {
                if (line.qty > 1) line.qty -= 1;
                else cart.splice(index, 1);
                renderCart();
              },
            }),
            h('span', { class: 'qty-value', text: String(line.qty) }),
            h('button', {
              class: 'qty-btn',
              text: '+',
              'aria-label': 'Увеличить',
              onClick: () => {
                if (line.qty < 99) line.qty += 1;
                renderCart();
              },
            })
          )
        )
      );

      // Добавки: доступны для всех позиций (ограничений совместимости в MVP нет).
      const addonRow = h('div', { class: 'cart-line-addons' });
      for (const addon of catalog.addons.filter((a) => a.active)) {
        const on = line.addonIds.has(addon.id);
        addonRow.appendChild(
          h('button', {
            class: `addon-toggle ${on ? 'on' : ''}`,
            text: `${addon.name} +${fmtMoney(addon.priceKopecks)}`,
            onClick: () => {
              if (on) line.addonIds.delete(addon.id);
              else line.addonIds.add(addon.id);
              renderCart();
            },
          })
        );
      }
      lineNode.appendChild(addonRow);
      cartWrap.appendChild(lineNode);
    });

    cartWrap.appendChild(
      h('div', { class: 'cart-summary' }, h('span', { text: 'Итого' }), h('span', { text: fmtMoney(totalSum()) }))
    );

    const noteInput = h('textarea', {
      rows: '2',
      placeholder: 'Комментарий к заказу (необязательно)',
    });
    noteInput.value = note;
    noteInput.addEventListener('input', () => {
      note = noteInput.value;
    });

    // Формат обслуживания: в зале / с собой (решение владельца 04.12.2026).
    const formatRow = h(
      'div',
      { class: 'field mt-8' },
      h('label', { text: 'Формат' }),
      h(
        'div',
        { class: 'segmented', role: 'group', 'aria-label': 'Формат заказа' },
        h('button', {
          type: 'button',
          class: `segment ${serviceFormat === 'hall' ? 'active' : ''}`,
          text: 'В зале',
          onClick: () => {
            serviceFormat = 'hall';
            renderCart();
          },
        }),
        h('button', {
          type: 'button',
          class: `segment ${serviceFormat === 'takeaway' ? 'active' : ''}`,
          text: 'С собой',
          onClick: () => {
            serviceFormat = 'takeaway';
            renderCart();
          },
        })
      )
    );

    cartWrap.appendChild(formatRow);
    cartWrap.appendChild(h('div', { class: 'field mt-8' }, noteInput));

    // Оплата при оформлении (доп. ТЗ §2): полная сумма фиксируется до
    // передачи заказа в приготовление.
    if (!editingOrderId) {
      cartWrap.appendChild(
        h(
          'div',
          { class: 'field mt-8' },
          h('label', { text: 'Оплата' }),
          h(
            'div',
            { class: 'segmented', role: 'group', 'aria-label': 'Способ оплаты' },
            ...[
              ['cash', 'Наличные'],
              ['card', 'Карта'],
              ['sbp', 'СБП'],
            ].map(([value, labelText]) =>
              h('button', {
                type: 'button',
                class: `segment ${paymentMethod === value ? 'active' : ''}`,
                text: labelText,
                onClick: () => {
                  paymentMethod = value;
                  renderCart();
                },
              })
            )
          ),
          h('div', {
            class: 'field-hint',
            text: 'Полная сумма заказа. Без оплаты заказ не поступит в приготовление.',
          })
        )
      );
    }

    const submitBtn = h('button', {
      class: 'btn btn-primary btn-block',
      text: editingOrderId ? 'Сохранить изменения' : 'Оплатить и отправить',
      onClick: async () => {
        if (submitting) return;
        if (cart.length === 0) {
          toast('Добавьте хотя бы одну позицию', 'error');
          return;
        }
        submitting = true;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Отправка…';
        try {
          const payload = {
            items: cart.map((line) => ({
              productId: line.productId,
              qty: line.qty,
              addonIds: [...line.addonIds],
            })),
            note: note.trim() || null,
            serviceFormat,
          };
          let order;
          if (editingOrderId) {
            order = await api.patch(`/api/orders/${editingOrderId}`, payload);
            toast('Состав заказа обновлён', 'success');
          } else {
            payload.requestId = requestId;
            payload.paymentMethod = paymentMethod;
            order = await api.post('/api/orders', payload);
            toast(
              `Заказ #${order.number} оплачен и отправлен в очередь`,
              'success'
            );
            cart = [];
            note = '';
            paymentMethod = 'cash';
            requestId = newRequestId();
          }
          navigate(`#/order/${order.id}`);
        } catch (err) {
          toast(err.message, 'error');
          submitBtn.disabled = false;
          submitBtn.textContent = editingOrderId ? 'Сохранить изменения' : 'Оплатить и отправить';
        } finally {
          submitting = false;
        }
      },
    });
    cartWrap.appendChild(submitBtn);
  }

  function renderCatalogPane() {
    clear(catalogWrap);
    const tabs = h('div', { class: 'catalog-tabs' });
    for (const category of categories) {
      tabs.appendChild(
        h('button', {
          class: `chip ${activeCategory === category.id ? 'active' : ''}`,
          text: category.name,
          onClick: () => {
            activeCategory = category.id;
            renderCatalogPane();
          },
        })
      );
    }
    catalogWrap.appendChild(tabs);

    const grid = h('div', { class: 'product-grid' });
    const products = catalog.products.filter((p) => p.categoryId === activeCategory && p.active);
    for (const product of products) {
      grid.appendChild(
        h(
          'button',
          {
            class: 'product-tile',
            onClick: () => {
              const existing = cart.find(
                (line) => line.productId === product.id && line.addonIds.size === 0
              );
              if (existing) existing.qty += 1;
              else cart.push({ productId: product.id, qty: 1, addonIds: new Set() });
              renderCart();
            },
          },
          h('span', { class: 'product-name', text: product.name }),
          h('span', {
            class: 'product-meta',
            text: product.volumeMl ? `${product.volumeMl} мл` : '',
          }),
          h('span', { class: 'product-price', text: fmtMoney(product.priceKopecks) })
        )
      );
    }
    if (products.length === 0) {
      grid.appendChild(h('div', { class: 'muted', text: 'В категории нет доступных товаров' }));
    }
    catalogWrap.appendChild(grid);
  }

  const title = h('h1', {
    class: 'page-title',
    text: editingOrderId ? `Редактирование заказа #${editingOrderId}` : 'Новый заказ',
  });
  container.appendChild(title);
  container.appendChild(
    h('button', {
      class: 'btn btn-ghost mb-8',
      text: editingOrderId ? '← К карточке заказа' : '← К очереди',
      onClick: () => navigate(editingOrderId ? `#/order/${editingOrderId}` : '#/queue'),
    })
  );
  container.appendChild(h('div', { class: 'new-order-layout' }, catalogWrap, cartWrap));

  renderCatalogPane();
  renderCart();
}

export async function refresh(container, params) {
  // Обновляем каталог при его изменении: перерисовываем форму,
  // сохраняя текущую корзину (render не перестраивает её при
  // повторном открытии того же заказа).
  invalidate('catalog');
  const savedCart = cart;
  const savedNote = note;
  const savedFormat = serviceFormat;
  const savedEdit = loadedEditId;
  clear(container);
  await render(container, params);
  // Если render перестроил форму неизбежно (например, после входа),
  // возвращаем введённые данные пользователя.
  if (savedEdit === loadedEditId) {
    cart = savedCart;
    note = savedNote;
    serviceFormat = savedFormat;
  }
}

export function cleanup() {
  // Корзина намеренно сохраняется между открытиями экрана,
  // чтобы случайный переход не увёл введённый заказ.
}
