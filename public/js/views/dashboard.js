/**
 * Главная панель: операционные показатели и финансовая сводка
 * для администратора (доп. ТЗ §7: продажи, возвраты, выручка).
 */

import { api } from '../api.js';
import { getState } from '../store.js';
import { h, clear, navigate, fmtMoney, fmtTime, orderStatusBadge } from '../ui.js';

const ORDER_LINKS = {
  new: '#/queue',
  in_progress: '#/queue',
  awaiting_assembly: '#/queue',
  ready_for_pickup: '#/queue',
};

export async function render(container) {
  container.appendChild(h('h1', { class: 'page-title', text: 'Главная панель' }));
  const root = h('div', {});
  container.appendChild(root);

  await draw(root);
}

async function draw(root) {
  clear(root);
  const [dashboard, stats] = await Promise.all([
    api.get('/api/dashboard'),
    api.get('/api/dashboard/stats'),
  ]);

  /* Счётчики заказов */
  const cards = h(
    'div',
    { class: 'grid-4' },
    statCard('Новые', dashboard.counts.new, () => navigate('#/queue')),
    statCard('В работе', dashboard.counts.in_progress, () => navigate('#/queue')),
    statCard('Ожидают сборки', dashboard.counts.awaiting_assembly, () => navigate('#/queue')),
    statCard('Готовы к выдаче', dashboard.counts.ready_for_pickup, () => navigate('#/queue')),
    statCard('Выданы сегодня', dashboard.counts.issuedToday),
    statCard('Отменены сегодня', dashboard.counts.cancelledToday),
    statCard('Заказов всего (14 дн.)', stats.totalOrders),
    statCard('Из них выдано (14 дн.)', stats.issued)
  );
  root.appendChild(cards);

  /* Финансовая сводка — только для администратора (доп. ТЗ §7). */
  const me = getState().me;
  if (me && me.role === 'admin') {
    const financeSection = await buildFinanceSection();
    if (financeSection) root.appendChild(financeSection);
  }

  /* Две колонки: загрузка + последние заказы */
  const loadCard = h('div', { class: 'card' }, h('div', { class: 'card-title', text: 'Загрузка бариста' }));
  if (dashboard.load.length === 0) {
    loadCard.appendChild(h('div', { class: 'muted', text: 'Нет активных бариста' }));
  }
  for (const row of dashboard.load) {
    loadCard.appendChild(
      h(
        'div',
        { class: 'load-row' },
        h(
          'div',
          {},
          h('div', { class: 'load-name', text: row.displayName }),
          h('div', {
            class: 'load-detail',
            text: `Заказов: ${row.openOrders} · Позиций в работе: ${row.inProgressItems} · Ожидают: ${row.waitingItems}`,
          })
        ),
        h('span', { class: 'small muted', text: `готово сегодня: ${row.doneToday}` })
      )
    );
  }

  const recentCard = h('div', { class: 'card' }, h('div', { class: 'card-title', text: 'Последние заказы' }));
  if (dashboard.recent.length === 0) {
    recentCard.appendChild(h('div', { class: 'muted', text: 'Заказов пока нет' }));
  }
  const recentTable = h('table', { class: 'data' });
  recentTable.appendChild(
    h('thead', {}, h('tr', {}, h('th', { text: '№' }), h('th', { text: 'Статус' }), h('th', { text: 'Время' }), h('th', { text: 'Сумма' }), h('th', { text: 'Ответственный' })))
  );
  const recentBody = h('tbody', {});
  for (const order of dashboard.recent) {
    recentBody.appendChild(
      h(
        'tr',
        { class: 'clickable', onClick: () => navigate(`#/order/${order.id}`) },
        h('td', { class: 'bold', text: `#${order.number}` }),
        h('td', {}, orderStatusBadge(order.status)),
        h('td', { text: fmtTime(order.issuedAt || order.createdAt) }),
        h('td', { text: fmtMoney(order.totalKopecks) }),
        h('td', { text: order.responsible || '—' })
      )
    );
  }
  recentTable.appendChild(recentBody);
  recentCard.appendChild(h('div', { class: 'table-wrap' }, recentTable));

  root.appendChild(h('div', { class: 'grid-2 mt-12' }, loadCard, recentCard));

  /* Статистика */
  const statsCard = h('div', { class: 'card mt-12' }, h('div', { class: 'card-title', text: 'Операционная статистика (14 дней)' }));

  statsCard.appendChild(h('div', { class: 'bold mb-8', text: 'Заказы по дням' }));
  const maxDay = Math.max(1, ...stats.byDay.map((d) => d.count));
  if (stats.byDay.length === 0) {
    statsCard.appendChild(h('div', { class: 'muted', text: 'Нет данных за период' }));
  }
  for (const day of stats.byDay) {
    statsCard.appendChild(
      barRow(day.day.split('-').reverse().join('.'), day.count, maxDay)
    );
  }

  statsCard.appendChild(h('div', { class: 'bold mt-12 mb-8', text: 'Популярные позиции (по количеству)' }));
  const maxTop = Math.max(1, ...stats.topItems.map((t) => t.qty));
  if (stats.topItems.length === 0) {
    statsCard.appendChild(h('div', { class: 'muted', text: 'Нет данных за период' }));
  }
  for (const item of stats.topItems) {
    statsCard.appendChild(barRow(item.name, item.qty, maxTop));
  }

  statsCard.appendChild(h('div', { class: 'bold mt-12 mb-8', text: 'Распределение по статусам' }));
  const maxStatus = Math.max(1, ...stats.byStatus.map((s) => s.count));
  const statusLabels = {
    new: 'Новые',
    in_progress: 'В работе',
    awaiting_assembly: 'Ожидает сборки',
    ready_for_pickup: 'Готов к выдаче',
    issued: 'Выданы',
    cancelled: 'Отменены',
  };
  for (const row of stats.byStatus) {
    statsCard.appendChild(barRow(statusLabels[row.status] || row.status, row.count, maxStatus));
  }

  root.appendChild(statsCard);
}

/** Финансовая сводка за сегодня для администратора (доп. ТЗ §7). */
async function buildFinanceSection() {
  let financeStats;
  try {
    financeStats = (await api.get('/api/finance')).stats;
  } catch {
    return null; // нет прав или недоступно — блок просто не показывается
  }
  const t = financeStats.today;
  return h(
    'div',
    { class: 'mt-12' },
    h('div', { class: 'card-title', text: 'Финансы (сегодня)' }),
    h(
      'div',
      { class: 'grid-4 mt-8' },
      statCard('Продажи', fmtMoney(t.salesTotalKopecks)),
      statCard('Возвраты', fmtMoney(t.refundsTotalKopecks)),
      statCard('Выручка', fmtMoney(t.netKopecks)),
      statCard('Оплачено заказов', t.paidOrders)
    ),
    h('button', {
      class: 'btn btn-ghost mt-8',
      text: 'Открыть раздел «Финансы» →',
      onClick: () => navigate('#/finance'),
    })
  );
}

function statCard(label, value, onClick) {
  return h(
    'div',
    { class: `stat-card ${onClick ? 'clickable' : ''}`, onClick: onClick || null },
    h('div', { class: 'stat-value', text: String(value ?? 0) }),
    h('div', { class: 'stat-label', text: label })
  );
}

function barRow(label, value, max) {
  const pct = Math.max(2, Math.round((value / max) * 100));
  return h(
    'div',
    { class: 'bar-row' },
    h('span', { class: 'bar-label', text: label, title: label }),
    h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: `width:${pct}%` })),
    h('span', { class: 'bar-value', text: String(value) })
  );
}

export async function refresh(container) {
  const scroll = window.scrollY;
  clear(container);
  await render(container);
  window.scrollTo(0, scroll);
}
