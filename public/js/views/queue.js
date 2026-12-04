/**
 * Общая очередь заказов: статусы, время ожидания, взятие заказа,
 * загрузка бариста. Обновляется по SSE без ручного обновления страницы.
 */

import { api } from '../api.js';
import { getState } from '../store.js';
import {
  h,
  clear,
  toast,
  navigate,
  fmtTime,
  waitInfo,
  orderStatusBadge,
  fmtMoney,
} from '../ui.js';
import { serviceFormatLabel } from './labels.js';

const FILTERS = [
  ['all', 'Активные'],
  ['new', 'Новые'],
  ['in_progress', 'В работе'],
  ['awaiting_assembly', 'Сборка'],
  ['ready_for_pickup', 'Готовые'],
  ['closed', 'Завершённые'],
];

let activeFilter = 'all';
let tickTimer = null;
let lastData = { orders: [], load: [] };

function statusQuery(filter) {
  switch (filter) {
    case 'all':
      return 'status=new,in_progress,awaiting_assembly,ready_for_pickup';
    case 'closed':
      return 'status=issued,cancelled';
    default:
      return `status=${filter}`;
  }
}

export async function render(container) {
  container.appendChild(h('h1', { class: 'page-title', text: 'Очередь заказов' }));
  const toolbar = h('div', { class: 'queue-toolbar' });
  const listWrap = h('div', {});
  const sideWrap = h('div', {});
  container.appendChild(h('div', { class: 'queue-layout' }, h('div', {}, toolbar, listWrap), sideWrap));

  function renderToolbar() {
    clear(toolbar);
    for (const [key, label] of FILTERS) {
      toolbar.appendChild(
        h('button', {
          class: `chip ${activeFilter === key ? 'active' : ''}`,
          text: label,
          onClick: () => {
            activeFilter = key;
            refresh(container).catch((err) => toast(err.message, 'error'));
          },
        })
      );
    }
    toolbar.appendChild(
      h('button', {
        class: 'chip',
        text: '⟳ Обновить',
        onClick: () => refresh(container).catch((err) => toast(err.message, 'error')),
      })
    );
  }

  async function loadData() {
    const [ordersData, loadData] = await Promise.all([
      api.get(`/api/orders?${statusQuery(activeFilter)}`),
      api.get('/api/staff/load'),
    ]);
    lastData = { orders: ordersData.orders, load: loadData.load };
  }

  function renderList() {
    clear(listWrap);
    const { orders } = lastData;
    if (orders.length === 0) {
      listWrap.appendChild(
        h('div', { class: 'empty-state', text: 'Заказов в этом статусе нет' })
      );
      return;
    }
    for (const order of orders) {
      listWrap.appendChild(orderCard(order));
    }
  }

  function renderSide() {
    clear(sideWrap);
    const me = getState().me;
    const load = lastData.load;
    if (!load || load.length === 0) return;

    sideWrap.appendChild(
      h(
        'div',
        { class: 'card' },
        h('div', { class: 'card-title', text: 'Загрузка бариста' }),
        ...load.map((row) =>
          h(
            'div',
            { class: 'load-row' },
            h(
              'div',
              {},
              h('div', { class: 'load-name', text: row.displayName }),
              h('div', {
                class: 'load-detail',
                text: `Заказов: ${row.openOrders} · Позиций: ${row.assignedItems} (в работе ${row.inProgressItems})`,
              })
            ),
            h('span', {
              class: 'small muted',
              text: `готово сегодня: ${row.doneToday}`,
            })
          )
        ),
        me && me.role !== 'admin'
          ? h('div', { class: 'field-hint mt-8', text: 'Полная информация доступна администратору.' })
          : null
      )
    );
  }

  function orderCard(order) {
    const me = getState().me;
    const wait = waitInfo(order.createdAt);
    const itemsPreview = order.items
      .map((i) => `${i.nameSnapshot}${i.qty > 1 ? ` ×${i.qty}` : ''}`)
      .join(', ');

    const card = h(
      'div',
      {
        class: `order-card s-${order.status}`,
        onClick: () => navigate(`#/order/${order.id}`),
      },
      h(
        'div',
        { class: 'order-card-main' },
        h(
          'div',
          { class: 'row' },
          h('span', { class: 'order-number', text: `#${order.number}` }),
          orderStatusBadge(order.status),
          order.paid === false && !['issued', 'cancelled'].includes(order.status)
            ? h('span', { class: 'format-badge unpaid', text: 'Не оплачен' })
            : null
        ),
        h('div', { class: 'order-meta', text: `Создан в ${fmtTime(order.createdAt)} · позиций: ${order.itemCount}` }),
        h('div', { class: 'order-items-preview', text: itemsPreview || '—' }),
        order.serviceFormat
          ? h('span', {
              class: `format-badge ${order.serviceFormat === 'takeaway' ? 'takeaway' : ''}`,
              text: serviceFormatLabel(order.serviceFormat),
            })
          : null,
        order.responsible
          ? h('div', { class: 'order-meta', text: `Ответственный: ${order.responsible.displayName}` })
          : h('div', { class: 'order-meta', text: 'Ответственный не назначен' })
      ),
      h(
        'div',
        { class: 'order-card-side' },
        h('span', {
          class: `wait-time ${wait.late ? 'late' : ''}`,
          text:
            order.status === 'issued' || order.status === 'cancelled'
              ? fmtTime(order.issuedAt || order.cancelledAt || order.createdAt)
              : `ждёт ${wait.label}`,
        }),
        h('span', { class: 'order-total', text: fmtMoney(order.totalKopecks) }),
        canTake(order, me)
          ? h('button', {
              class: 'btn btn-primary btn-small',
              text: 'Взять заказ',
              onClick: async (e) => {
                e.stopPropagation();
                e.currentTarget.disabled = true;
                try {
                  await api.post(`/api/orders/${order.id}/take`, {});
                  toast(`Заказ #${order.number} взят в работу`, 'success');
                } catch (err) {
                  toast(err.message, 'error');
                  e.currentTarget.disabled = false;
                }
              },
            })
          : null
      )
    );
    return card;
  }

  function canTake(order, me) {
    if (!me) return false;
    if (order.status !== 'new') return false;
    if (order.paid === false) return false; // без оплаты в приготовление нельзя
    return me.role === 'barista' || me.role === 'admin';
  }

  renderToolbar();
  await loadData();
  renderList();
  renderSide();

  if (tickTimer) clearInterval(tickTimer);
  tickTimer = setInterval(() => {
    // Живое время ожидания: обновляем подписи без сетевых запросов.
    if (!document.body.contains(listWrap)) {
      clearInterval(tickTimer);
      tickTimer = null;
      return;
    }
    for (const card of listWrap.querySelectorAll('.order-card')) {
      const number = card.querySelector('.order-number').textContent.replace('#', '');
      const order = lastData.orders.find((o) => String(o.number) === number);
      const waitEl = card.querySelector('.wait-time');
      if (order && waitEl && !['issued', 'cancelled'].includes(order.status)) {
        const wait = waitInfo(order.createdAt);
        waitEl.textContent = `ждёт ${wait.label}`;
        waitEl.classList.toggle('late', wait.late);
      }
    }
  }, 30_000);
}

export async function refresh(container) {
  clear(container);
  await render(container);
}

export function cleanup() {
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
}
