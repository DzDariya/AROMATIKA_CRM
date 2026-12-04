/** Общие подписи для журнала и истории заказов. */

import { fmtMoney } from '../ui.js';

export const ACTION_LABELS = {
  order_created: 'Создан заказ',
  order_updated: 'Изменён состав заказа',
  order_taken: 'Заказ взят в работу',
  item_assigned: 'Назначение исполнителя',
  item_status_changed: 'Статус позиции',
  order_status_changed: 'Статус заказа',
  order_issued: 'Заказ выдан',
  order_cancelled: 'Заказ отменён',
  item_cancelled: 'Позиция отменена',
  payment_recorded: 'Принята оплата',
  order_refunded: 'Полный возврат',
  item_refunded: 'Возврат по позиции',
  replacement_recorded: 'Замена позиции',
  category_created: 'Создана категория',
  category_updated: 'Изменена категория',
  product_created: 'Добавлен товар',
  product_updated: 'Изменён товар',
  addon_created: 'Добавлена добавка',
  addon_updated: 'Изменена добавка',
  user_created: 'Создан сотрудник',
  user_updated: 'Изменён сотрудник',
  system_setup: 'Первоначальная настройка',
};

/** Способы оплаты (доп. ТЗ §2). */
export const PAYMENT_METHOD_LABELS = {
  cash: 'Наличные',
  card: 'Банковская карта',
  sbp: 'СБП',
};

export function paymentMethodLabel(method) {
  return PAYMENT_METHOD_LABELS[method] || method || '—';
}

/** Виды возвратов (доп. ТЗ §4). */
export const REFUND_KIND_LABELS = {
  full: 'Полный возврат',
  item: 'Возврат позиции',
  difference: 'Возврат разницы (замена)',
};

export const STATUS_HISTORY_LABELS = {
  new: 'Новый',
  in_progress: 'В работе',
  awaiting_assembly: 'Ожидает сборки',
  ready_for_pickup: 'Готов к выдаче',
  issued: 'Выдан',
  cancelled: 'Отменён',
  pending: 'Ожидает приготовления',
  ready: 'Готова',
};

export const SERVICE_FORMAT_LABELS = {
  hall: 'В зале',
  takeaway: 'С собой',
};

/** Подпись формата обслуживания; для старых заказов без формата — пусто. */
export function serviceFormatLabel(format) {
  return SERVICE_FORMAT_LABELS[format] || '';
}

export function formatHistoryEntry(entry) {
  const who = entry.userName || 'Система';
  const label = ACTION_LABELS[entry.action] || entry.action;
  const d = entry.details || {};
  let extra = '';
  if (entry.action === 'item_status_changed') {
    extra = ` — «${d.name || 'позиция'}»: ${STATUS_HISTORY_LABELS[d.from] || d.from} → ${STATUS_HISTORY_LABELS[d.to] || d.to}`;
  } else if (entry.action === 'order_status_changed') {
    extra = `: ${STATUS_HISTORY_LABELS[d.from] || d.from || '—'} → ${STATUS_HISTORY_LABELS[d.to] || d.to}`;
  } else if (entry.action === 'item_assigned') {
    extra = ` — «${d.itemIdNumber || 'позиция'}»`;
  } else if (entry.action === 'order_cancelled' || entry.action === 'item_cancelled') {
    extra = d.reason ? ` — ${d.reason}` : '';
  } else if (entry.action === 'order_created') {
    extra = ` — №${d.number || ''}`;
  } else if (entry.action === 'payment_recorded') {
    extra = ` — ${fmtMoney(d.amountKopecks || 0)} · ${paymentMethodLabel(d.method)}`;
  } else if (entry.action === 'order_refunded' || entry.action === 'item_refunded') {
    const kind = d.kind && d.kind !== 'full' && d.kind !== 'item' ? ' (разница при замене)' : '';
    extra = ` — ${fmtMoney(d.amountKopecks || 0)} · ${paymentMethodLabel(d.method)}${kind}`;
    if (d.reason) extra += ` · ${d.reason}`;
  } else if (entry.action === 'replacement_recorded') {
    extra = ` — «${d.originalName || ''}» → «${d.newName || ''}»`;
    if (d.reason) extra += ` · ${d.reason}`;
  } else if (entry.action === 'product_updated' && d.priceChanged) {
    extra = ` — «${d.name || ''}», новая цена`;
  }
  return `${who}: ${label}${extra}`;
}
