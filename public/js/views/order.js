/**
 * Карточка заказа: состав, исполнители, действия жизненного цикла,
 * история изменений. Все действия выполняются через серверный API.
 */

import { api } from '../api.js';
import { getState } from '../store.js';
import {
  h,
  clear,
  toast,
  navigate,
  modal,
  fmtMoney,
  fmtDateTime,
  fmtTime,
  waitInfo,
  orderStatusBadge,
  itemStatusBadge,
} from '../ui.js';
import { formatHistoryEntry, serviceFormatLabel, paymentMethodLabel, REFUND_KIND_LABELS } from './labels.js';

let staffCache = null;

async function loadStaff() {
  if (!staffCache) {
    const data = await api.get('/api/staff');
    staffCache = data.users;
  }
  return staffCache;
}

async function action(fn, container, params) {
  try {
    await fn();
  } catch (err) {
    toast(err.message, 'error');
  }
  await refresh(container, params);
}

/**
 * Отмена заказа целиком (только администратор, сервер это проверяет).
 * opts.message позволяет переопределить пояснение, например при переходе
 * из отмены последней позиции. Для оплаченного заказа в пояснении
 * добавляется напоминание о полном возврате (доп. ТЗ §4).
 */
async function cancelOrderFlow(order, container, params, opts = {}) {
  const refundNote = order.payment
    ? ` Оплаченная сумма ${fmtMoney(order.payment.amountKopecks)} будет возвращена полностью тем же способом оплаты.`
    : '';
  const result = await modal({
    title: opts.title || `Отменить заказ #${order.number}?`,
    message: `${opts.message || 'Укажите причину отмены — она сохранится в истории.'}${refundNote}`,
    confirmLabel: 'Отменить заказ',
    danger: true,
    fields: [{ name: 'reason', label: 'Причина отмены', required: true, type: 'textarea' }],
  });
  if (!result) return;
  await action(async () => {
    await api.post(`/api/orders/${order.id}/cancel`, { reason: result.reason });
    toast(order.payment ? 'Заказ отменён — возврат оформлен' : 'Заказ отменён', 'success');
  }, container, params);
}

/** Приём оплаты: официант по своим заказам, администратор по любым. */
function canPay(order, me) {
  if (!['waiter', 'admin'].includes(me.role)) return false;
  if (['issued', 'cancelled'].includes(order.status)) return false;
  return me.role === 'admin' || order.createdBy.id === me.id;
}

async function payFlow(order, container, params) {
  const result = await modal({
    title: `Оплата заказа #${order.number}`,
    message: `Сумма: ${fmtMoney(order.totalKopecks)}. Оплата полная — до передачи заказа в приготовление.`,
    confirmLabel: 'Подтвердить оплату',
    fields: [
      {
        name: 'method',
        label: 'Способ оплаты',
        type: 'select',
        options: [
          { value: 'cash', label: 'Наличные' },
          { value: 'card', label: 'Банковская карта' },
          { value: 'sbp', label: 'СБП' },
        ],
      },
    ],
  });
  if (!result) return;
  await action(async () => {
    await api.post(`/api/orders/${order.id}/pay`, { method: result.method });
    toast('Оплата принята — заказ поступил в очередь', 'success');
  }, container, params);
}

export async function render(container, params) {
  const order = await api.get(`/api/orders/${params.id}`);
  const me = getState().me;
  const staff = await loadStaff().catch(() => []);

  const backLink = h('button', {
    class: 'btn btn-ghost mb-8',
    text: '← К очереди',
    onClick: () => navigate('#/queue'),
  });

  container.appendChild(backLink);

  /* ---- Шапка ---- */
  const wait = waitInfo(order.createdAt);
  const head = h(
    'div',
    { class: 'card' },
    h(
      'div',
      { class: 'order-head' },
      h(
        'div',
        { class: 'order-head-left' },
        h('span', { class: 'order-number', text: `Заказ #${order.number}` }),
        orderStatusBadge(order.status),
        order.serviceFormat
          ? h('span', {
              class: `format-badge ${order.serviceFormat === 'takeaway' ? 'takeaway' : ''}`,
              text: serviceFormatLabel(order.serviceFormat),
            })
          : null,
        h('span', {
          class: `wait-time ${wait.late && !['issued', 'cancelled'].includes(order.status) ? 'late' : ''}`,
          text: ['issued', 'cancelled'].includes(order.status)
            ? `завершён в ${fmtTime(order.issuedAt || order.cancelledAt)}`
            : `ждёт ${wait.label}`,
        })
      ),
      h('div', { class: 'order-head-left' },
        h('span', { class: 'bold', text: fmtMoney(order.totalKopecks) }))
    ),
    h('div', { class: 'order-meta mt-8', text: `Создан: ${fmtDateTime(order.createdAt)} · ${order.createdBy.displayName}` }),
    order.responsible
      ? h('div', { class: 'order-meta', text: `Ответственный: ${order.responsible.displayName}` })
      : h('div', { class: 'order-meta', text: 'Ответственный не назначен' }),
    order.note ? h('div', { class: 'order-meta', text: `Комментарий: ${order.note}` }) : null,
    order.payment
      ? h('div', {
          class: 'order-meta order-paid',
          text: `Оплачено: ${fmtMoney(order.payment.amountKopecks)} · ${paymentMethodLabel(order.payment.method)} · ${fmtDateTime(order.payment.paidAt)} · ${order.payment.paidBy.displayName}`,
        })
      : !['issued', 'cancelled'].includes(order.status)
        ? h('div', {
            class: 'order-meta field-error',
            text: 'Заказ не оплачен — в приготовление не поступит.',
          })
        : null,
    order.status === 'cancelled'
      ? h('div', { class: 'field-error mt-8', text: `Отменён: ${order.cancelReason || 'причина не указана'}` })
      : null,
    h('div', { class: 'order-actions' }, ...headActions(order, me, container, params))
  );
  container.appendChild(head);

  /* ---- Позиции ---- */
  const itemsCard = h(
    'div',
    { class: 'card' },
    h('div', { class: 'card-title', text: 'Состав заказа' })
  );
  for (const item of order.items) {
    itemsCard.appendChild(await renderItem(item, order, me, staff, container, params));
  }
  container.appendChild(itemsCard);

  /* ---- Возвраты (доп. ТЗ §6) ---- */
  if (order.refunds && order.refunds.length > 0) {
    const refundsCard = h(
      'div',
      { class: 'card' },
      h('div', { class: 'card-title', text: 'Возвраты' })
    );
    const table = h('table', { class: 'data' });
    table.appendChild(
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', { text: 'Дата' }),
          h('th', { text: 'Вид' }),
          h('th', { text: 'Сумма' }),
          h('th', { text: 'Способ' }),
          h('th', { text: 'Причина' }),
          h('th', { text: 'Сотрудник' })
        )
      )
    );
    const body = h('tbody', {});
    for (const refund of order.refunds) {
      body.appendChild(
        h(
          'tr',
          {},
          h('td', { text: fmtDateTime(refund.createdAt) }),
          h('td', { text: REFUND_KIND_LABELS[refund.kind] || refund.kind }),
          h('td', { class: 'bold', text: fmtMoney(refund.amountKopecks) }),
          h('td', { text: paymentMethodLabel(refund.method) }),
          h('td', { text: refund.reason || '—' }),
          h('td', { text: refund.createdBy.displayName || '—' })
        )
      );
    }
    table.appendChild(body);
    refundsCard.appendChild(h('div', { class: 'table-wrap' }, table));
    container.appendChild(refundsCard);
  }

  /* ---- История ---- */
  const historyCard = h(
    'div',
    { class: 'card' },
    h('div', { class: 'card-title', text: 'История изменений' })
  );
  if (!order.history || order.history.length === 0) {
    historyCard.appendChild(h('div', { class: 'muted small', text: 'Событий пока нет' }));
  } else {
    const list = h('ul', { class: 'history-list' });
    for (const entry of order.history) {
      list.appendChild(
        h(
          'li',
          {},
          h('span', { class: 'history-time', text: fmtDateTime(entry.createdAt) }),
          formatHistoryEntry(entry)
        )
      );
    }
    historyCard.appendChild(list);
  }
  container.appendChild(historyCard);
}

function headActions(order, me, container, params) {
  const actions = [];

  // Оплата заказа — до взятия в приготовление (доп. ТЗ §2).
  if (!order.payment && canPay(order, me)) {
    actions.push(
      h('button', {
        class: 'btn btn-primary',
        text: `Принять оплату ${fmtMoney(order.totalKopecks)}`,
        onClick: () => payFlow(order, container, params),
      })
    );
  }

  if (order.status === 'new' && order.payment && (me.role === 'barista' || me.role === 'admin')) {
    actions.push(
      h('button', {
        class: 'btn btn-primary',
        text: 'Взять заказ в работу',
        onClick: () =>
          action(async () => {
            await api.post(`/api/orders/${order.id}/take`, {});
            toast('Заказ взят в работу', 'success');
          }, container, params),
      })
    );
  }

  if (order.status === 'awaiting_assembly' && canManageOrder(order, me)) {
    actions.push(
      h('button', {
        class: 'btn btn-primary',
        text: 'Собран — готов к выдаче',
        onClick: () =>
          action(async () => {
            await api.post(`/api/orders/${order.id}/assemble`, {});
            toast('Заказ готов к выдаче', 'success');
          }, container, params),
      })
    );
  }

  if (order.status === 'ready_for_pickup' && (me.role === 'waiter' || me.role === 'admin')) {
    actions.push(
      h('button', {
        class: 'btn btn-primary',
        text: 'Выдать заказ',
        onClick: () =>
          action(async () => {
            await api.post(`/api/orders/${order.id}/issue`, {});
            toast('Заказ отмечен выданным', 'success');
          }, container, params),
      })
    );
  }

  if (order.status === 'new' && (me.role === 'admin' || order.createdBy.id === me.id)) {
    actions.push(
      h('button', {
        class: 'btn',
        text: 'Изменить состав',
        onClick: () => navigate(`#/edit/${order.id}`),
      })
    );
  }

  if (me.role === 'admin' && !['issued', 'cancelled'].includes(order.status)) {
    actions.push(
      h('button', {
        class: 'btn btn-danger',
        text: 'Отменить заказ',
        onClick: () => cancelOrderFlow(order, container, params),
      })
    );
  }

  if (actions.length === 0) {
    actions.push(h('span', { class: 'muted', text: statusHint(order, me) }));
  }
  return actions;
}

function statusHint(order, me) {
  switch (order.status) {
    case 'new':
      return 'Ожидает взятия бариста в работу.';
    case 'in_progress':
      return me.role === 'waiter'
        ? 'Заказ готовится. Вы получите уведомление о готовности.'
        : 'Готовьте позиции и распределяйте их между коллегами.';
    case 'awaiting_assembly':
      return 'Все позиции готовы — ответственный подтверждает сборку.';
    case 'ready_for_pickup':
      return 'Заказ собран и ожидает выдачи клиенту.';
    case 'issued':
      return 'Заказ выдан клиенту.';
    case 'cancelled':
      return 'Заказ отменён.';
    default:
      return '';
  }
}

function canManageOrder(order, me) {
  return me.role === 'admin' || (order.responsible && order.responsible.id === me.id);
}

async function renderItem(item, order, me, staff, container, params) {
  const replacement = (order.replacements || []).find((r) => r.newItemId === item.id);

  const canAssign =
    canManageOrder(order, me) &&
    ['new', 'in_progress'].includes(order.status) &&
    !['ready', 'cancelled'].includes(item.status);

  const canChangeStatus =
    !['issued', 'cancelled'].includes(order.status) &&
    item.status !== 'cancelled' &&
    (me.role === 'admin' ||
      (order.responsible && order.responsible.id === me.id) ||
      (item.assignee && item.assignee.id === me.id));

  const canCancelItem =
    canManageOrder(order, me) &&
    ['new', 'in_progress'].includes(order.status) &&
    item.status !== 'cancelled';

  const node = h(
    'div',
    { class: `order-item ${item.status === 'ready' ? 'done' : ''} ${item.status === 'cancelled' ? 'cancelled' : ''}` },
    h(
      'div',
      { class: 'order-item-top' },
      h(
        'div',
        {},
        h('span', { class: 'order-item-name', text: item.nameSnapshot }),
        item.volumeMlSnapshot ? h('span', { class: 'muted small', text: ` · ${item.volumeMlSnapshot} мл` }) : null,
        h('span', { class: 'muted small', text: ` × ${item.qty}` })
      ),
      itemStatusBadge(item.status)
    ),
    item.addons && item.addons.length > 0
      ? h('div', {
          class: 'order-item-addons',
          text: `Добавки: ${item.addons.map((a) => `${a.nameSnapshot} (+${fmtMoney(a.priceKopecks)})`).join(', ')}`,
        })
      : null,
    item.replacesItemId
      ? h('div', {
          class: 'order-item-addons',
          text: `Замена: взамен «${item.replacesName || 'позиции'}»`,
        })
      : null,
    replacement && replacement.differenceKopecks > 0
      ? h('div', {
          class: 'order-item-addons',
          text: 'Клиент не доплачивает разницу — дополнительные расходы несёт кафе',
        })
      : null,
    h('div', { class: 'order-item-bottom' },
      h('span', { class: 'bold', text: fmtMoney(item.lineTotalKopecks) }),
      h('span', {
        class: 'assignee-label',
        text: item.assignee
          ? `Исполнитель: ${item.assignee.displayName}`
          : 'Исполнитель не назначен',
      })
    ),
    item.cancelReason ? h('div', { class: 'field-error small', text: `Причина отмены: ${item.cancelReason}` }) : null
  );

  /* Назначение исполнителя */
  if (canAssign) {
    const options = staff.filter((u) => u.active && (u.role === 'barista' || u.role === 'admin'));
    const select = h(
      'select',
      { style: 'min-height:36px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:#fff;' },
      h('option', { value: '', text: '— исполнитель —' }),
      ...options.map((u) => h('option', { value: String(u.id), text: u.displayName, selected: u.id === (item.assignee && item.assignee.id) }))
    );
    const assignBtn = h('button', {
      class: 'btn btn-small',
      text: 'Назначить',
      onClick: () =>
        action(async () => {
          if (!select.value) {
            toast('Выберите сотрудника', 'error');
            return;
          }
          await api.post(`/api/orders/${order.id}/items/${item.id}/assign`, {
            assigneeId: Number(select.value),
          });
          toast('Исполнитель назначен', 'success');
        }, container, params),
    });
    node.querySelector('.order-item-bottom').appendChild(
      h('div', { class: 'order-item-controls' }, select, assignBtn)
    );
  }

  /* Статусы и отмена позиции */
  const controls = h('div', { class: 'order-item-controls mt-8' });

  if (canChangeStatus && item.status === 'pending') {
    controls.appendChild(
      h('button', {
        class: 'btn btn-primary btn-small',
        text: 'Начать приготовление',
        onClick: () =>
          action(async () => {
            await api.post(`/api/orders/${order.id}/items/${item.id}/status`, { status: 'in_progress' });
            toast('Позиция в работе', 'success');
          }, container, params),
      })
    );
  }

  if (canChangeStatus && item.status === 'in_progress') {
    controls.appendChild(
      h('button', {
        class: 'btn btn-primary btn-small',
        text: 'Позиция готова',
        onClick: () =>
          action(async () => {
            await api.post(`/api/orders/${order.id}/items/${item.id}/status`, { status: 'ready' });
            toast('Позиция готова', 'success');
          }, container, params),
      })
    );
  }

  if (canCancelItem) {
    controls.appendChild(
      h('button', {
        class: 'btn btn-danger btn-small',
        text: order.payment ? 'Возврат или замена…' : 'Отменить позицию',
        onClick: async () => {
          const activeCount = order.items.filter((i) => i.status !== 'cancelled').length;

          /* ---- Оплаченный заказ: возврат или замена (доп. ТЗ §4–§5) ---- */
          if (order.payment) {
            const choice = await modal({
              title: `Оплаченная позиция: решение по «${item.nameSnapshot}»`,
              message:
                'Позицию нельзя приготовить. Возврат — полная стоимость позиции; замена — другой продукт: доплаты нет, а при замене на более дешёвый продукт разница возвращается тем же способом.',
              confirmLabel: 'Продолжить',
              fields: [
                { name: 'reason', label: 'Причина', type: 'textarea', required: true },
                {
                  name: 'resolution',
                  label: 'Решение',
                  type: 'select',
                  options: [
                    { value: 'refund', label: 'Возврат стоимости позиции' },
                    { value: 'replace', label: 'Замена на другой продукт' },
                  ],
                },
              ],
            });
            if (!choice) return;

            if (choice.resolution === 'replace') {
              let catalog = getState().catalog;
              if (!catalog) {
                catalog = await api.get('/api/catalog');
                getState().catalog = catalog;
              }
              const products = catalog.products.filter((p) => p.active && p.id !== item.productId);
              const pick = await modal({
                title: 'Замена позиции',
                message: `Клиент выбрал замену «${item.nameSnapshot}» на другой продукт. Количество останется прежним: ${item.qty} шт. Согласие клиента обязательно.`,
                confirmLabel: 'Оформить замену',
                fields: [
                  {
                    name: 'replacementProductId',
                    label: 'Замена на продукт',
                    type: 'select',
                    options: products.map((p) => ({
                      value: String(p.id),
                      label: `${p.name}${p.volumeMl ? `, ${p.volumeMl} мл` : ''} — ${fmtMoney(p.priceKopecks)}`,
                    })),
                  },
                  { name: 'clientConsent', label: 'Клиент согласен на замену', type: 'checkbox' },
                ],
              });
              if (!pick) return;
              if (!pick.clientConsent) {
                toast('Замена возможна только с согласия клиента', 'error');
                return;
              }
              await action(async () => {
                await api.post(`/api/orders/${order.id}/items/${item.id}/cancel`, {
                  reason: choice.reason,
                  resolution: 'replace',
                  replacementProductId: Number(pick.replacementProductId),
                  clientConsent: true,
                });
                toast('Замена оформлена', 'success');
              }, container, params);
              return;
            }

            // Возврат: последнюю активную позицию отдельно не закрыть —
            // только вместе с отменой всего заказа.
            if (activeCount <= 1) {
              if (me.role === 'admin') {
                await cancelOrderFlow(order, container, params, {
                  title: 'Отменить заказ целиком?',
                  message: `«${item.nameSnapshot}» — последняя активная позиция: возврат по ней возможен только вместе с отменой всего заказа. Укажите причину — она сохранится в истории.`,
                });
              } else {
                await modal({
                  title: 'Нельзя отменить последнюю позицию',
                  message: `«${item.nameSnapshot}» — последняя активная позиция: оформить возврат по ней отдельно нельзя — отменяется только весь заказ. Это может сделать администратор — обратитесь к нему.`,
                  confirmLabel: 'Понятно',
                  onlyConfirm: true,
                });
              }
              return;
            }

            await action(async () => {
              await api.post(`/api/orders/${order.id}/items/${item.id}/cancel`, {
                reason: choice.reason,
                resolution: 'refund',
              });
              toast('Возврат стоимости позиции оформлен', 'success');
            }, container, params);
            return;
          }

          /* ---- Неоплаченный заказ: обычное движение с причиной ---- */
          // Последняя активная позиция: отменить её отдельно нельзя —
          // система требует отменить заказ целиком (сервер вернёт 409).
          if (activeCount <= 1) {
            if (me.role === 'admin') {
              await cancelOrderFlow(order, container, params, {
                title: 'Отменить заказ целиком?',
                message: `«${item.nameSnapshot}» — последняя активная позиция заказа: отменить её отдельно нельзя, поэтому отменяется весь заказ. Укажите причину — она сохранится в истории.`,
              });
            } else {
              await modal({
                title: 'Нельзя отменить последнюю позицию',
                message: `«${item.nameSnapshot}» — последняя активная позиция заказа, поэтому отменить её отдельно нельзя: отменяется только весь заказ целиком. Это может сделать администратор — обратитесь к нему.`,
                confirmLabel: 'Понятно',
                onlyConfirm: true,
              });
            }
            return;
          }
          const result = await modal({
            title: 'Отменить позицию?',
            message: `«${item.nameSnapshot}» будет отменена с указанием причины.`,
            confirmLabel: 'Отменить позицию',
            danger: true,
            fields: [{ name: 'reason', label: 'Причина отмены', required: true, type: 'textarea' }],
          });
          if (!result) return;
          await action(async () => {
            await api.post(`/api/orders/${order.id}/items/${item.id}/cancel`, { reason: result.reason });
            toast('Позиция отменена', 'success');
          }, container, params);
        },
      })
    );
  }

  if (controls.children.length > 0) node.appendChild(controls);

  /* История назначений позиции */
  if (item.assignments && item.assignments.length > 0) {
    const lines = item.assignments.map(
      (a) =>
        `${a.assignee.displayName} — с ${fmtDateTime(a.assignedAt)}${a.endedAt ? ` по ${fmtDateTime(a.endedAt)}` : ' (сейчас)'}` +
        `, назначил: ${a.assignedBy.displayName}`
    );
    node.appendChild(h('div', { class: 'order-item-addons mt-8', text: `Назначения: ${lines.join(' | ')}` }));
  }

  return node;
}

export async function refresh(container, params) {
  clear(container);
  await render(container, params);
}
