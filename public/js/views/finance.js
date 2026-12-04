/**
 * Финансы (только администратор): статистика продаж, возвратов и замен,
 * причины операций и история финансовых операций (доп. ТЗ §6–§7).
 *
 * Выручка = оплаты − возвраты. Замены не создают дополнительной продажи,
 * а возвраты уменьшают фактическую выручку.
 */

import { api } from '../api.js';
import { h, clear, fmtMoney, fmtDateTime } from '../ui.js';
import { paymentMethodLabel, REFUND_KIND_LABELS } from './labels.js';

const OPERATION_LABELS = {
  payment: 'Оплата',
  refund: 'Возврат',
  replacement: 'Замена',
};

export async function render(container) {
  container.appendChild(h('h1', { class: 'page-title', text: 'Финансы' }));
  const root = h('div', {});
  container.appendChild(root);
  await draw(root);
}

async function draw(root) {
  clear(root);
  const data = await api.get('/api/finance');
  const s = data.stats;

  /* Итоги */
  root.appendChild(
    h(
      'div',
      { class: 'grid-4' },
      statCard('Оплаченных заказов', String(s.paidOrders)),
      statCard('Продажи', fmtMoney(s.salesTotalKopecks)),
      statCard('Возвраты', fmtMoney(s.refundsTotalKopecks)),
      statCard('Выручка', fmtMoney(s.netKopecks), 'Продажи минус возвраты')
    )
  );
  root.appendChild(
    h(
      'div',
      { class: 'grid-4 mt-12' },
      statCard('Полных возвратов', String(s.fullRefunds)),
      statCard('Возвратов позиций', String(s.itemRefunds)),
      statCard('Возвратов разницы', String(s.differenceRefunds), 'При замене на дешевле'),
      statCard('Замен', String(s.replacements))
    )
  );

  /* Сегодня */
  root.appendChild(
    h(
      'div',
      { class: 'card mt-12' },
      h('div', { class: 'card-title', text: 'За сегодня' }),
      h('div', {
        class: 'order-meta',
        text: `Оплаченных заказов: ${s.today.paidOrders} · Продажи: ${fmtMoney(s.today.salesTotalKopecks)} · Возвраты: ${fmtMoney(s.today.refundsTotalKopecks)} · Выручка: ${fmtMoney(s.today.netKopecks)}`,
      })
    )
  );

  /* Причины возвратов и замен */
  const reasonsCard = h(
    'div',
    { class: 'card mt-12' },
    h('div', { class: 'card-title', text: 'Причины возвратов и замен' })
  );
  const reasonsGrid = h('div', { class: 'grid-2' });

  const refundCol = h('div', {}, h('div', { class: 'bold mb-8', text: 'Возвраты' }));
  if (s.refundReasons.length === 0) {
    refundCol.appendChild(h('div', { class: 'muted small', text: 'Возвратов не было' }));
  }
  for (const row of s.refundReasons) {
    refundCol.appendChild(
      h(
        'div',
        { class: 'load-row' },
        h('span', { class: 'load-name', text: row.reason }),
        h('span', { class: 'small muted', text: `${row.count} · ${fmtMoney(row.amountKopecks)}` })
      )
    );
  }

  const replacementCol = h('div', {}, h('div', { class: 'bold mb-8', text: 'Замены' }));
  if (s.replacementReasons.length === 0) {
    replacementCol.appendChild(h('div', { class: 'muted small', text: 'Замен не было' }));
  }
  for (const row of s.replacementReasons) {
    replacementCol.appendChild(
      h(
        'div',
        { class: 'load-row' },
        h('span', { class: 'load-name', text: row.reason }),
        h('span', { class: 'small muted', text: `${row.count}` })
      )
    );
  }
  reasonsGrid.appendChild(refundCol);
  reasonsGrid.appendChild(replacementCol);
  reasonsCard.appendChild(reasonsGrid);
  root.appendChild(reasonsCard);

  /* История операций */
  const opsCard = h(
    'div',
    { class: 'card mt-12' },
    h('div', { class: 'card-title', text: 'История финансовых операций' })
  );
  if (data.operations.length === 0) {
    opsCard.appendChild(h('div', { class: 'muted', text: 'Операций пока нет' }));
  } else {
    const table = h('table', { class: 'data' });
    table.appendChild(
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', { text: 'Дата' }),
          h('th', { text: 'Операция' }),
          h('th', { text: 'Заказ' }),
          h('th', { text: 'Сумма' }),
          h('th', { text: 'Способ' }),
          h('th', { text: 'Сотрудник' }),
          h('th', { text: 'Сведения' })
        )
      )
    );
    const body = h('tbody', {});
    for (const op of data.operations) {
      body.appendChild(
        h(
          'tr',
          {},
          h('td', { text: fmtDateTime(op.at) }),
          h('td', {
            text:
              op.kind === 'refund'
                ? REFUND_KIND_LABELS[op.refundKind] || OPERATION_LABELS.refund
                : OPERATION_LABELS[op.kind] || op.kind,
          }),
          h('td', { text: `#${op.orderNumber}` }),
          h('td', { class: 'bold', text: fmtMoney(op.amountKopecks ?? 0) }),
          h('td', { text: op.method ? paymentMethodLabel(op.method) : '—' }),
          h('td', { text: op.user ? op.user.displayName : '—' }),
          h('td', { text: operationDetails(op) })
        )
      );
    }
    table.appendChild(body);
    opsCard.appendChild(h('div', { class: 'table-wrap' }, table));
  }
  root.appendChild(opsCard);
}

function operationDetails(op) {
  if (op.kind === 'replacement') {
    const diff =
      op.differenceKopecks > 0
        ? ` · разница ${fmtMoney(op.differenceKopecks)} не доплачивается`
        : op.differenceKopecks < 0
          ? ` · возврат разницы ${fmtMoney(-op.differenceKopecks)}`
          : '';
    return `«${op.originalName}» → «${op.newName}»${diff}${op.reason ? ` · ${op.reason}` : ''}`;
  }
  if (op.kind === 'refund' && op.reason) return op.reason;
  if (op.kind === 'payment') return 'Полная оплата заказа';
  return '';
}

function statCard(label, value, hint) {
  return h(
    'div',
    { class: 'stat-card' },
    h('div', { class: 'stat-value', text: String(value) }),
    h('div', { class: 'stat-label', text: label }),
    hint ? h('div', { class: 'small muted', text: hint }) : null
  );
}

export async function refresh(container) {
  const scroll = window.scrollY;
  clear(container);
  await render(container);
  window.scrollTo(0, scroll);
}
