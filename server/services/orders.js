'use strict';

/**
 * Заказы: создание, очередь, взятие в работу, распределение позиций,
 * статусы, сборка, выдача, отмена.
 *
 * Ключевые гарантии:
 *  - все расчёты стоимости выполняются на сервере, в копейках;
 *  - в заказе хранятся снимки названия и цены — правки каталога
 *    не меняют оформленные заказы;
 *  - взятие заказа и смена статусов — условные UPDATE внутри
 *    транзакции BEGIN IMMEDIATE: одновременные действия двух сотрудников
 *    не приводят к двойному назначению или потере изменений;
 *  - у позиции может быть только одно незакрытое назначение
 *    (уникальный индекс в схеме);
 *  - все значимые действия попадают в журнал и порождают события SSE.
 */

const { badRequest, forbidden, notFound, conflict } = require('../lib/http');
const {
  asObject,
  requireString,
  requireInt,
  requireOneOf,
  optionalInt,
  optionalString,
} = require('../lib/validate');
const audit = require('./audit');
const notifications = require('./notifications');
const finance = require('./finance');
const { broadcast } = require('./events');

const OPEN_ORDER_STATUSES = ['new', 'in_progress', 'awaiting_assembly', 'ready_for_pickup'];
const ORDER_STATUS_PRIORITY = {
  new: 0,
  in_progress: 1,
  awaiting_assembly: 2,
  ready_for_pickup: 3,
  issued: 4,
  cancelled: 5,
};

const isAdmin = (user) => user.role === 'admin';

/**
 * Формат обслуживания (решение владельца от 04.12.2026):
 * 'hall' — в зале, 'takeaway' — с собой. Доставка и иные форматы
 * не вводятся до отдельного согласования (ТЗ §12).
 */
const SERVICE_FORMATS = ['hall', 'takeaway'];

/** Разбор формата: отсутствие → fallback, пусто → NULL, иное значение → 400. */
function parseServiceFormat(value, fallback) {
  if (value === undefined) return fallback;
  if (value === null || value === '') return null;
  if (!SERVICE_FORMATS.includes(value)) {
    throw badRequest('Формат заказа: укажите «В зале» (hall) или «С собой» (takeaway)');
  }
  return value;
}

function nowIso() {
  return new Date().toISOString();
}

function loadOrder(db, id) {
  const order = db.get('SELECT * FROM orders WHERE id = ?', id);
  if (!order) throw notFound('Заказ не найден');
  return order;
}

function loadItem(db, orderId, itemId) {
  const item = db.get('SELECT * FROM order_items WHERE id = ? AND order_id = ?', itemId, orderId);
  if (!item) throw notFound('Позиция заказа не найдена');
  return item;
}

function activeBaristaOrAdmin(db, userId) {
  const row = db.get('SELECT id, role, active, display_name FROM users WHERE id = ?', userId);
  if (!row || !row.active) return null;
  if (row.role !== 'barista' && row.role !== 'admin') return null;
  return row;
}

/* ------------------------------------------------------------------ */
/* Расчёты                                                            */
/* ------------------------------------------------------------------ */

function validateItemsInput(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw badRequest('Заказ должен содержать хотя бы одну позицию');
  }
  if (rawItems.length > 50) throw badRequest('Слишком много позиций в заказе');
  return rawItems.map((raw, index) => {
    asObject(raw, `Позиция №${index + 1} должна быть объектом`);
    const productId = requireInt(raw.productId, `Товар в позиции №${index + 1}`);
    const qty = requireInt(raw.qty, `Количество в позиции №${index + 1}`, { min: 1, max: 99 });
    const addonIds = raw.addonIds === undefined || raw.addonIds === null ? [] : raw.addonIds;
    if (!Array.isArray(addonIds)) {
      throw badRequest(`Добавки в позиции №${index + 1} должны быть списком`);
    }
    if (addonIds.length > 10) throw badRequest(`Слишком много добавок в позиции №${index + 1}`);
    const uniqueAddons = [...new Set(addonIds.map((a) => requireInt(a, 'Добавка')))];
    return { productId, qty, addonIds: uniqueAddons };
  });
}

/**
 * Рассчитать стоимость позиций по данным каталога.
 * Возвращает готовые строки для вставки в заказ.
 */
function buildOrderLines(db, itemsInput) {
  const productIds = itemsInput.map((i) => i.productId);
  const addonIds = [...new Set(itemsInput.flatMap((i) => i.addonIds))];
  const products = new Map();
  for (const id of productIds) {
    const row = db.get(
      'SELECT id, category_id, name, volume_ml, price_kopecks, active FROM products WHERE id = ?',
      id
    );
    if (!row) throw badRequest(`Товар #${id} не найден в каталоге`);
    if (!row.active) throw badRequest(`Товар «${row.name}» временно недоступен`);
    products.set(row.id, row);
  }
  const addons = new Map();
  for (const id of addonIds) {
    const row = db.get('SELECT id, name, price_kopecks, active FROM addons WHERE id = ?', id);
    if (!row) throw badRequest(`Добавка #${id} не найдена в каталоге`);
    if (!row.active) throw badRequest(`Добавка «${row.name}» временно недоступна`);
    addons.set(row.id, row);
  }

  return itemsInput.map((input) => {
    const product = products.get(input.productId);
    const lineAddons = input.addonIds.map((id) => addons.get(id));
    const addonSum = lineAddons.reduce((sum, a) => sum + a.price_kopecks, 0);
    const unitWithAddons = product.price_kopecks + addonSum;
    return {
      product,
      qty: input.qty,
      addons: lineAddons,
      unitPriceKopecks: product.price_kopecks,
      lineTotalKopecks: unitWithAddons * input.qty,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Чтение                                                             */
/* ------------------------------------------------------------------ */

function mapItemRow(row, addonRows, assignmentRows) {
  return {
    id: row.id,
    productId: row.product_id,
    nameSnapshot: row.name_snapshot,
    volumeMlSnapshot: row.volume_ml_snapshot,
    unitPriceKopecks: row.unit_price_kopecks,
    qty: row.qty,
    lineTotalKopecks: row.line_total_kopecks,
    status: row.status,
    replacesItemId: row.replaces_item_id ?? null,
    assignee: row.assignee_id
      ? { id: row.assignee_id, displayName: row.assignee_name || null }
      : null,
    assignedAt: row.assigned_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    cancelledAt: row.cancelled_at,
    cancelReason: row.cancel_reason,
    addons: addonRows.map((a) => ({
      nameSnapshot: a.name_snapshot,
      priceKopecks: a.price_kopecks,
    })),
    assignments: assignmentRows.map((a) => ({
      assignee: { id: a.assignee_id, displayName: a.assignee_name },
      assignedBy: { id: a.assigned_by_id, displayName: a.assigned_by_name },
      assignedAt: a.assigned_at,
      endedAt: a.ended_at,
    })),
  };
}

function getItemsForOrders(db, orderIds) {
  if (orderIds.length === 0) return new Map();
  const placeholders = orderIds.map(() => '?').join(',');
  const itemRows = db.all(
    `SELECT i.*, u.display_name AS assignee_name
       FROM order_items i
       LEFT JOIN users u ON u.id = i.assignee_id
      WHERE i.order_id IN (${placeholders})
      ORDER BY i.id`,
    ...orderIds
  );
  const addonRows = db.all(
    `SELECT a.order_item_id, a.name_snapshot, a.price_kopecks
       FROM order_item_addons a
       JOIN order_items i ON i.id = a.order_item_id
      WHERE i.order_id IN (${placeholders})
      ORDER BY a.id`,
    ...orderIds
  );
  const assignmentRows = db.all(
    `SELECT s.order_item_id, s.assignee_id, su.display_name AS assignee_name,
            s.assigned_by AS assigned_by_id, bu.display_name AS assigned_by_name,
            s.assigned_at, s.ended_at
       FROM item_assignments s
       JOIN order_items i ON i.id = s.order_item_id
       LEFT JOIN users su ON su.id = s.assignee_id
       LEFT JOIN users bu ON bu.id = s.assigned_by
      WHERE i.order_id IN (${placeholders})
      ORDER BY s.id`,
    ...orderIds
  );

  const byItem = new Map();
  for (const a of addonRows) {
    if (!byItem.has(a.order_item_id)) byItem.set(a.order_item_id, { addons: [], assignments: [] });
    byItem.get(a.order_item_id).addons.push(a);
  }
  for (const a of assignmentRows) {
    if (!byItem.has(a.order_item_id)) byItem.set(a.order_item_id, { addons: [], assignments: [] });
    byItem.get(a.order_item_id).assignments.push(a);
  }

  const byOrder = new Map(orderIds.map((id) => [id, []]));
  for (const row of itemRows) {
    const extra = byItem.get(row.id) || { addons: [], assignments: [] };
    byOrder.get(row.order_id).push(mapItemRow(row, extra.addons, extra.assignments));
  }
  // Для позиции-замены подставляем название первоначальной позиции.
  for (const items of byOrder.values()) {
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const item of items) {
      if (item.replacesItemId) {
        const original = byId.get(item.replacesItemId);
        item.replacesName = original ? original.nameSnapshot : null;
      }
    }
  }
  return byOrder;
}

function mapOrderRow(row) {
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    serviceFormat: row.service_format ?? null,
    createdBy: { id: row.created_by, displayName: row.created_by_name || null },
    responsible: row.responsible_id
      ? { id: row.responsible_id, displayName: row.responsible_name || null }
      : null,
    totalKopecks: row.total_kopecks,
    itemCount: row.item_count,
    paid: Boolean(row.payment_id),
    note: row.note,
    cancelReason: row.cancel_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    takenAt: row.taken_at,
    assembledAt: row.assembled_at,
    issuedAt: row.issued_at,
    cancelledAt: row.cancelled_at,
  };
}

const ORDER_SELECT = `
  SELECT o.*,
         cu.display_name AS created_by_name,
         ru.display_name AS responsible_name,
         p.id AS payment_id
    FROM orders o
    LEFT JOIN users cu ON cu.id = o.created_by
    LEFT JOIN users ru ON ru.id = o.responsible_id
    LEFT JOIN payments p ON p.order_id = o.id`;

function listOrders(db, { statuses } = {}) {
  const wanted = Array.isArray(statuses) && statuses.length
    ? statuses.filter((s) => ORDER_STATUS_PRIORITY[s] !== undefined)
    : OPEN_ORDER_STATUSES;
  if (wanted.length === 0) return [];
  const placeholders = wanted.map(() => '?').join(',');
  const rows = db.all(
    `${ORDER_SELECT} WHERE o.status IN (${placeholders}) ORDER BY o.created_at ASC, o.id ASC`,
    ...wanted
  );
  const itemsByOrder = getItemsForOrders(db, rows.map((r) => r.id));
  return rows.map((row) => ({
    ...mapOrderRow(row),
    items: itemsByOrder.get(row.id) || [],
  }));
}

function getOrderDetail(db, id) {
  const row = db.get(`${ORDER_SELECT} WHERE o.id = ?`, id);
  if (!row) throw notFound('Заказ не найден');
  const itemsByOrder = getItemsForOrders(db, [row.id]);
  const history = audit.listAudit(db, { entityType: 'order', entityId: row.id, limit: 200 }).reverse();

  const paymentRow = db.get(
    `SELECT p.*, u.display_name AS paid_by_name
       FROM payments p LEFT JOIN users u ON u.id = p.paid_by
      WHERE p.order_id = ?`,
    id
  );
  const refundRows = db.all(
    `SELECT r.*, u.display_name AS created_by_name
       FROM refunds r LEFT JOIN users u ON u.id = r.created_by
      WHERE r.order_id = ? ORDER BY r.id`,
    id
  );
  const replacementRows = db.all(
    `SELECT r.*, u.display_name AS created_by_name
       FROM replacements r LEFT JOIN users u ON u.id = r.created_by
      WHERE r.order_id = ? ORDER BY r.id`,
    id
  );

  return {
    ...mapOrderRow(row),
    items: itemsByOrder.get(row.id) || [],
    history,
    payment: paymentRow
      ? {
          amountKopecks: paymentRow.amount_kopecks,
          method: paymentRow.method,
          paidAt: paymentRow.paid_at,
          paidBy: { id: paymentRow.paid_by, displayName: paymentRow.paid_by_name },
        }
      : null,
    refunds: refundRows.map((r) => ({
      id: r.id,
      orderItemId: r.order_item_id,
      kind: r.kind,
      amountKopecks: r.amount_kopecks,
      method: r.method,
      reason: r.reason,
      createdAt: r.created_at,
      createdBy: { id: r.created_by, displayName: r.created_by_name },
    })),
    replacements: replacementRows.map((r) => ({
      id: r.id,
      orderItemId: r.order_item_id,
      newItemId: r.new_item_id,
      originalName: r.original_name,
      newName: r.new_name,
      originalPriceKopecks: r.original_price_kopecks,
      newPriceKopecks: r.new_price_kopecks,
      differenceKopecks: r.difference_kopecks,
      reason: r.reason,
      clientConsented: Boolean(r.client_consented),
      createdAt: r.created_at,
      createdBy: { id: r.created_by, displayName: r.created_by_name },
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Создание и редактирование (до взятия в работу)                     */
/* ------------------------------------------------------------------ */

function insertOrderLines(db, orderId, lines) {
  for (const line of lines) {
    const itemResult = db.run(
      `INSERT INTO order_items
         (order_id, product_id, name_snapshot, volume_ml_snapshot, unit_price_kopecks,
          qty, line_total_kopecks, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      orderId,
      line.product.id,
      line.product.name,
      line.product.volume_ml,
      line.unitPriceKopecks,
      line.qty,
      line.lineTotalKopecks,
      nowIso(),
      nowIso()
    );
    const itemId = Number(itemResult.lastInsertRowid);
    for (const addon of line.addons) {
      db.run(
        `INSERT INTO order_item_addons (order_item_id, addon_id, name_snapshot, price_kopecks)
         VALUES (?, ?, ?, ?)`,
        itemId,
        addon.id,
        addon.name,
        addon.price_kopecks
      );
    }
  }
}

function createOrder(db, user, body) {
  asObject(body);
  const requestId = optionalString(body.requestId, 'Идентификатор запроса', { max: 100 });
  const note = optionalString(body.note, 'Комментарий', { max: 500 });
  const serviceFormat = parseServiceFormat(body.serviceFormat, 'hall');
  // Оплата при оформлении (доп. ТЗ §2): при указании способа оплата
  // фиксируется в той же транзакции, что и заказ. Без оплаты заказ
  // не может быть взят в приготовление — см. takeOrder.
  const paymentMethod =
    body.paymentMethod === undefined || body.paymentMethod === null || body.paymentMethod === ''
      ? null
      : finance.parseMethod(body.paymentMethod, 'Способ оплаты');
  const itemsInput = validateItemsInput(body.items);
  const lines = buildOrderLines(db, itemsInput);
  const totalKopecks = lines.reduce((sum, l) => sum + l.lineTotalKopecks, 0);
  const itemCount = lines.reduce((sum, l) => sum + l.qty, 0);

  const created = db.transactionSync((tx) => {
    // Защита от двойного нажатия «Создать заказ»: повторный запрос
    // с тем же requestId возвращает уже созданный заказ.
    if (requestId) {
      const existing = tx.get('SELECT id FROM orders WHERE request_id = ?', requestId);
      if (existing) return { id: existing.id, duplicated: true, paid: false };
    }

    const maxRow = tx.get('SELECT COALESCE(MAX(number), 0) AS max FROM orders');
    const number = maxRow.max + 1;
    const timestamp = nowIso();
    const result = tx.run(
      `INSERT INTO orders
         (number, status, created_by, responsible_id, total_kopecks, item_count, note,
          service_format, request_id, created_at, updated_at)
       VALUES (?, 'new', ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
      number,
      user.id,
      totalKopecks,
      itemCount,
      note,
      serviceFormat,
      requestId,
      timestamp,
      timestamp
    );
    const orderId = Number(result.lastInsertRowid);
    insertOrderLines(tx, orderId, lines);
    audit.log(tx, {
      userId: user.id,
      action: 'order_created',
      entityType: 'order',
      entityId: orderId,
      details: { number, totalKopecks, itemCount, serviceFormat },
    });
    if (paymentMethod) {
      tx.run(
        `INSERT INTO payments (order_id, amount_kopecks, method, paid_by, paid_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        orderId,
        totalKopecks,
        paymentMethod,
        user.id,
        timestamp,
        timestamp
      );
      audit.log(tx, {
        userId: user.id,
        action: 'payment_recorded',
        entityType: 'order',
        entityId: orderId,
        details: { number, amountKopecks: totalKopecks, method: paymentMethod },
      });
    }
    return { id: orderId, duplicated: false, paid: Boolean(paymentMethod) };
  });

  if (created.duplicated) {
    return getOrderDetail(db, created.id);
  }

  // Уведомляем бариста только после оплаты: неоплаченный заказ
  // в приготовление не поступает (доп. ТЗ §2).
  if (created.paid) {
    finance.notifyBaristas(db, created.id);
  }

  broadcast('orders_changed');
  return getOrderDetail(db, created.id);
}

function editOrder(db, user, id, body) {
  asObject(body);
  const order = loadOrder(db, id);
  if (order.status !== 'new') {
    throw conflict('Изменять состав можно только до взятия заказа в работу');
  }
  if (finance.getPayment(db, id)) {
    throw conflict('Состав оплаченного заказа изменить нельзя: сумма уже зафиксирована');
  }
  if (!(isAdmin(user) || order.created_by === user.id)) {
    throw forbidden('Изменить заказ может его создатель или администратор');
  }
  const itemsInput = validateItemsInput(body.items);
  const note = body.note !== undefined ? optionalString(body.note, 'Комментарий', { max: 500 }) : order.note;
  const serviceFormat =
    body.serviceFormat !== undefined ? parseServiceFormat(body.serviceFormat, null) : order.service_format;
  const lines = buildOrderLines(db, itemsInput);
  const totalKopecks = lines.reduce((sum, l) => sum + l.lineTotalKopecks, 0);
  const itemCount = lines.reduce((sum, l) => sum + l.qty, 0);

  db.transactionSync((tx) => {
    tx.run('DELETE FROM order_items WHERE order_id = ?', id);
    insertOrderLines(tx, id, lines);
    tx.run(
      'UPDATE orders SET total_kopecks = ?, item_count = ?, note = ?, service_format = ?, updated_at = ? WHERE id = ?',
      totalKopecks,
      itemCount,
      note,
      serviceFormat,
      nowIso(),
      id
    );
    audit.log(tx, {
      userId: user.id,
      action: 'order_updated',
      entityType: 'order',
      entityId: id,
      details: { totalKopecks, itemCount, serviceFormat },
    });
  });

  broadcast('orders_changed');
  return getOrderDetail(db, id);
}

/* ------------------------------------------------------------------ */
/* Взятие заказа и распределение позиций                              */
/* ------------------------------------------------------------------ */

function takeOrder(db, user, id, body = {}) {
  const requestedAssignee = body.assigneeId !== undefined ? requireInt(body.assigneeId, 'Ответственный') : null;

  const result = db.transactionSync((tx) => {
    const order = tx.get('SELECT * FROM orders WHERE id = ?', id);
    if (!order) throw notFound('Заказ не найден');
    if (order.status !== 'new') throw conflict('Заказ уже взят в работу');
    // Оплата обязательна до передачи в приготовление (доп. ТЗ §2).
    if (!finance.getPayment(tx, id)) {
      throw conflict('Заказ не оплачен: оплатите заказ, прежде чем брать его в приготовление');
    }

    const targetId = requestedAssignee ?? user.id;
    if (targetId !== user.id && !isAdmin(user)) {
      throw forbidden('Назначать ответственного другого сотрудника может только администратор');
    }
    const target = activeBaristaOrAdmin(tx, targetId);
    if (!target) throw badRequest('Нельзя назначить этого сотрудника ответственным');

    const updated = tx.run(
      `UPDATE orders
          SET status = 'in_progress', responsible_id = ?, taken_at = ?, updated_at = ?
        WHERE id = ? AND status = 'new'`,
      targetId,
      nowIso(),
      nowIso(),
      id
    );
    if (updated.changes !== 1) throw conflict('Заказ уже взят в работу');

    audit.log(tx, {
      userId: user.id,
      action: 'order_taken',
      entityType: 'order',
      entityId: id,
      details: { number: order.number, responsibleId: targetId },
    });
    return { number: order.number, targetId };
  });

  if (result.targetId !== user.id) {
    notifications.create(db, {
      userId: result.targetId,
      orderId: id,
      type: 'order_taken',
      title: 'Вы ответственный за заказ',
      body: `Вас назначили ответственным за заказ №${result.number}`,
    });
  }
  broadcast('orders_changed');
  return getOrderDetail(db, id);
}

function assignItem(db, user, orderId, itemId, body) {
  asObject(body);
  const assigneeId = requireInt(body.assigneeId, 'Исполнитель');

  const outcome = db.transactionSync((tx) => {
    const order = tx.get('SELECT * FROM orders WHERE id = ?', orderId);
    if (!order) throw notFound('Заказ не найден');
    if (!['new', 'in_progress'].includes(order.status)) {
      throw conflict('Позиции можно назначать только для активного заказа');
    }
    if (!(isAdmin(user) || order.responsible_id === user.id)) {
      throw forbidden('Распределять позиции может ответственный за заказ или администратор');
    }
    const item = tx.get('SELECT * FROM order_items WHERE id = ? AND order_id = ?', itemId, orderId);
    if (!item) throw notFound('Позиция заказа не найдена');
    if (item.status === 'ready' || item.status === 'cancelled') {
      throw conflict('Эта позиция уже завершена');
    }
    const assignee = activeBaristaOrAdmin(tx, assigneeId);
    if (!assignee) throw badRequest('Нельзя назначить этого сотрудника');
    if (item.assignee_id === assigneeId) {
      return { unchanged: true };
    }

    const timestamp = nowIso();
    // Закрываем прежнее назначение — оно остаётся в истории.
    tx.run(
      'UPDATE item_assignments SET ended_at = ? WHERE order_item_id = ? AND ended_at IS NULL',
      timestamp,
      itemId
    );
    const inserted = tx.run(
      `INSERT INTO item_assignments (order_item_id, assignee_id, assigned_by, assigned_at, ended_at)
       VALUES (?, ?, ?, ?, NULL)`,
      itemId,
      assigneeId,
      user.id,
      timestamp
    );
    if (inserted.changes !== 1) throw conflict('Не удалось назначить позицию');

    // Условный UPDATE: если позицию параллельно завершили — конфликт.
    const updated = tx.run(
      `UPDATE order_items
          SET assignee_id = ?, assigned_at = ?, updated_at = ?
        WHERE id = ? AND order_id = ? AND status NOT IN ('ready', 'cancelled')`,
      assigneeId,
      timestamp,
      timestamp,
      itemId,
      orderId
    );
    if (updated.changes !== 1) throw conflict('Позиция уже завершена');

    audit.log(tx, {
      userId: user.id,
      action: 'item_assigned',
      entityType: 'order',
      entityId: orderId,
      details: {
        itemId,
        itemIdNumber: item.name_snapshot,
        from: item.assignee_id,
        to: assigneeId,
      },
    });
    return { unchanged: false, assigneeId, itemNumber: item.name_snapshot, orderNumber: order.number };
  });

  if (!outcome.unchanged && outcome.assigneeId !== user.id) {
    notifications.create(db, {
      userId: outcome.assigneeId,
      orderId,
      type: 'item_assigned',
      title: 'Вам назначена позиция',
      body: `Позиция «${outcome.itemNumber}» в заказе №${outcome.orderNumber}`,
    });
  }
  broadcast('orders_changed');
  return getOrderDetail(db, orderId);
}

/* ------------------------------------------------------------------ */
/* Статусы позиций и заказа                                           */
/* ------------------------------------------------------------------ */

/** Проверить, готовы ли все активные позиции, и перевести заказ к сборке. */
function checkAllItemsReady(tx, order, actor) {
  if (order.status !== 'in_progress') return null;
  const pending = tx.get(
    `SELECT COUNT(*) AS c FROM order_items
      WHERE order_id = ? AND status NOT IN ('ready', 'cancelled')`,
    order.id
  );
  if (pending.c > 0) return null;

  const active = tx.get(
    "SELECT COUNT(*) AS c FROM order_items WHERE order_id = ? AND status <> 'cancelled'",
    order.id
  );
  if (active.c === 0) return null;

  const updated = tx.run(
    `UPDATE orders SET status = 'awaiting_assembly', updated_at = ?
      WHERE id = ? AND status = 'in_progress'`,
    nowIso(),
    order.id
  );
  if (updated.changes !== 1) return null;

  audit.log(tx, {
    userId: actor.id,
    action: 'order_status_changed',
    entityType: 'order',
    entityId: order.id,
    details: { from: 'in_progress', to: 'awaiting_assembly', system: true },
  });

  if (order.responsible_id && order.responsible_id !== actor.id) {
    notifications.create(tx, {
      userId: order.responsible_id,
      orderId: order.id,
      type: 'all_items_ready',
      title: 'Все позиции готовы',
      body: `По заказу №${order.number} все позиции приготовлены — требуется сборка`,
    });
  }
  return 'awaiting_assembly';
}

function changeItemStatus(db, user, orderId, itemId, body) {
  asObject(body);
  const newStatus = requireString(body.status, 'Статус', { max: 30 });

  const outcome = db.transactionSync((tx) => {
    const order = tx.get('SELECT * FROM orders WHERE id = ?', orderId);
    if (!order) throw notFound('Заказ не найден');
    if (order.status === 'issued' || order.status === 'cancelled') {
      throw conflict('Заказ уже завершён');
    }
    const item = tx.get('SELECT * FROM order_items WHERE id = ? AND order_id = ?', itemId, orderId);
    if (!item) throw notFound('Позиция заказа не найдена');

    const allowedActor =
      isAdmin(user) || order.responsible_id === user.id || item.assignee_id === user.id;
    if (!allowedActor) throw forbidden('Менять статус может исполнитель, ответственный или администратор');

    if (item.status === 'cancelled') throw conflict('Позиция отменена');
    if (!['in_progress', 'ready'].includes(newStatus)) {
      throw badRequest('Недопустимый статус позиции');
    }
    if (newStatus === item.status) return { unchanged: true };

    const transitions = { pending: 'in_progress', in_progress: 'ready' };
    if (transitions[item.status] !== newStatus) {
      throw conflict('Недопустимый переход статуса позиции');
    }

    const timestamp = nowIso();
    let assigneeId = item.assignee_id;

    // Начало приготовления неназначенной позиции: сотрудник становится
    // её исполнителем с фиксацией в истории назначений.
    if (newStatus === 'in_progress' && !assigneeId) {
      assigneeId = user.id;
      tx.run(
        'UPDATE item_assignments SET ended_at = ? WHERE order_item_id = ? AND ended_at IS NULL',
        timestamp,
        itemId
      );
      tx.run(
        `INSERT INTO item_assignments (order_item_id, assignee_id, assigned_by, assigned_at, ended_at)
         VALUES (?, ?, ?, ?, NULL)`,
        itemId,
        assigneeId,
        user.id,
        timestamp
      );
    }

    const updated = tx.run(
      `UPDATE order_items
          SET status = ?, assignee_id = ?, started_at = ?, finished_at = ?, updated_at = ?
        WHERE id = ? AND order_id = ? AND status = ?`,
      newStatus,
      assigneeId,
      newStatus === 'in_progress' ? timestamp : item.started_at,
      newStatus === 'ready' ? timestamp : item.finished_at,
      timestamp,
      itemId,
      orderId,
      item.status
    );
    if (updated.changes !== 1) throw conflict('Статус позиции уже изменил другой сотрудник');

    audit.log(tx, {
      userId: user.id,
      action: 'item_status_changed',
      entityType: 'order',
      entityId: orderId,
      details: { itemId, name: item.name_snapshot, from: item.status, to: newStatus },
    });

    let orderStatusAfter = order.status;
    if (newStatus === 'ready') {
      orderStatusAfter = checkAllItemsReady(tx, order, user) || order.status;
    }
    return {
      unchanged: false,
      itemId,
      itemName: item.name_snapshot,
      orderNumber: order.number,
      orderStatusAfter,
      assignedNow: assigneeId !== item.assignee_id,
    };
  });

  broadcast('orders_changed');
  if (outcome.unchanged) return getOrderDetail(db, orderId);
  return getOrderDetail(db, orderId);
}

function assembleOrder(db, user, id) {
  const outcome = db.transactionSync((tx) => {
    const order = tx.get('SELECT * FROM orders WHERE id = ?', id);
    if (!order) throw notFound('Заказ не найден');
    if (order.status !== 'awaiting_assembly') {
      throw conflict('Заказ не ожидает сборки');
    }
    if (!(isAdmin(user) || order.responsible_id === user.id)) {
      throw forbidden('Подтвердить сборку может ответственный за заказ или администратор');
    }
    const updated = tx.run(
      `UPDATE orders SET status = 'ready_for_pickup', assembled_at = ?, updated_at = ?
        WHERE id = ? AND status = 'awaiting_assembly'`,
      nowIso(),
      nowIso(),
      id
    );
    if (updated.changes !== 1) throw conflict('Статус заказа уже изменился');
    audit.log(tx, {
      userId: user.id,
      action: 'order_status_changed',
      entityType: 'order',
      entityId: id,
      details: { from: 'awaiting_assembly', to: 'ready_for_pickup' },
    });
    return { number: order.number, creatorId: order.created_by };
  });

  if (outcome.creatorId !== user.id) {
    notifications.create(db, {
      userId: outcome.creatorId,
      orderId: id,
      type: 'order_ready',
      title: 'Заказ готов к выдаче',
      body: `Заказ №${outcome.number} собран и готов к выдаче`,
    });
  }
  broadcast('orders_changed');
  return getOrderDetail(db, id);
}

function issueOrder(db, user, id) {
  db.transactionSync((tx) => {
    const order = tx.get('SELECT * FROM orders WHERE id = ?', id);
    if (!order) throw notFound('Заказ не найден');
    if (order.status !== 'ready_for_pickup') {
      throw conflict('Заказ не готов к выдаче');
    }
    if (!(isAdmin(user) || user.role === 'waiter')) {
      throw forbidden('Выдать заказ может официант или администратор');
    }
    const updated = tx.run(
      `UPDATE orders SET status = 'issued', issued_at = ?, updated_at = ?
        WHERE id = ? AND status = 'ready_for_pickup'`,
      nowIso(),
      nowIso(),
      id
    );
    if (updated.changes !== 1) throw conflict('Статус заказа уже изменился');
    audit.log(tx, {
      userId: user.id,
      action: 'order_issued',
      entityType: 'order',
      entityId: id,
      details: { number: order.number },
    });
  });
  broadcast('orders_changed');
  return getOrderDetail(db, id);
}

function cancelOrder(db, user, id, body) {
  asObject(body);
  if (!isAdmin(user)) throw forbidden('Отменить заказ может только администратор');
  const reason = requireString(body.reason, 'Причина отмены', { max: 500 });

  db.transactionSync((tx) => {
    const order = tx.get('SELECT * FROM orders WHERE id = ?', id);
    if (!order) throw notFound('Заказ не найден');
    if (order.status === 'issued' || order.status === 'cancelled') {
      throw conflict('Этот заказ уже завершён');
    }
    const timestamp = nowIso();
    const updated = tx.run(
      `UPDATE orders
          SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, cancelled_at = ?, updated_at = ?
        WHERE id = ? AND status NOT IN ('issued', 'cancelled')`,
      reason,
      user.id,
      timestamp,
      timestamp,
      id
    );
    if (updated.changes !== 1) throw conflict('Заказ уже отменён или выдан');
    tx.run(
      `UPDATE order_items
          SET status = 'cancelled', cancel_reason = ?, cancelled_at = ?, updated_at = ?
        WHERE order_id = ? AND status <> 'cancelled'`,
      `Отмена заказа: ${reason}`,
      timestamp,
      timestamp,
      id
    );
    // Оплаченный заказ при отмене возвращается полностью и тем же способом
    // (доп. ТЗ §4): возврат — в той же транзакции, что и отмена.
    const payment = finance.getPayment(tx, id);
    if (payment) {
      finance.insertRefund(tx, {
        orderId: id,
        kind: 'full',
        amountKopecks: payment.amount_kopecks,
        method: payment.method,
        reason,
        userId: user.id,
      });
      audit.log(tx, {
        userId: user.id,
        action: 'order_refunded',
        entityType: 'order',
        entityId: id,
        details: {
          number: order.number,
          kind: 'full',
          amountKopecks: payment.amount_kopecks,
          method: payment.method,
          reason,
        },
      });
    }
    tx.run(
      'UPDATE item_assignments SET ended_at = ? WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ?) AND ended_at IS NULL',
      timestamp,
      id
    );
    audit.log(tx, {
      userId: user.id,
      action: 'order_cancelled',
      entityType: 'order',
      entityId: id,
      details: { number: order.number, reason },
    });
  });

  broadcast('orders_changed');
  return getOrderDetail(db, id);
}

/**
 * Отмена позиции. Для оплаченного заказа обязательно решение (доп. ТЗ §4–§5):
 *  - resolution='refund' — возврат полной стоимости позиции;
 *  - resolution='replace' — замена на другой продукт с согласия клиента
 *    (доплата не взнимается; при замене на более дешёвый продукт разница
 *    возвращается автоматически тем же способом).
 * Для неоплаченного заказа — обычная отмена с причиной (как раньше).
 */
function cancelItem(db, user, orderId, itemId, body) {
  asObject(body);
  const reason = requireString(body.reason, 'Причина отмены', { max: 500 });
  const resolution =
    body.resolution === undefined || body.resolution === null || body.resolution === ''
      ? null
      : requireOneOf(body.resolution, 'Решение по позиции', ['refund', 'replace']);

  const outcome = db.transactionSync((tx) => {
    const order = tx.get('SELECT * FROM orders WHERE id = ?', orderId);
    if (!order) throw notFound('Заказ не найден');
    if (!['new', 'in_progress'].includes(order.status)) {
      throw conflict('Позиции можно отменять только до сборки заказа');
    }
    // Создатель заказа (официант), ответственный (в т.ч. бариста) и
    // администратор — доп. ТЗ §3 плюс решение владельца: бариста тоже
    // может оформить возврат/замену в своём заказе.
    if (!(isAdmin(user) || order.responsible_id === user.id || order.created_by === user.id)) {
      throw forbidden('Отменить позицию может ответственный, создатель заказа или администратор');
    }
    const item = tx.get('SELECT * FROM order_items WHERE id = ? AND order_id = ?', itemId, orderId);
    if (!item) throw notFound('Позиция заказа не найдена');
    if (item.status === 'cancelled') throw conflict('Позиция уже отменена');

    const payment = finance.getPayment(tx, orderId);
    if (payment && !resolution) {
      throw badRequest('Для оплаченного заказа укажите решение: возврат стоимости или замена');
    }

    // Замена допустима и для последней активной позиции — заказ при этом
    // не отменяется. Возврат/простая отмена последней позиции возможны
    // только вместе с отменой всего заказа (см. ниже).
    if (resolution !== 'replace') {
      const activeCount = tx.get(
        "SELECT COUNT(*) AS c FROM order_items WHERE order_id = ? AND status <> 'cancelled'",
        orderId
      );
      if (activeCount.c <= 1) {
        throw conflict(
          'Нельзя отменить последнюю активную позицию: отмените заказ целиком (это может сделать только администратор)'
        );
      }
    }

    const timestamp = nowIso();

    /* ---------- Замена позиции ---------- */
    if (resolution === 'replace') {
      const replacementProductId = requireInt(body.replacementProductId, 'Товар для замены');
      const consent = body.clientConsent === true || body.clientConsent === 'true' || body.clientConsent === 1;
      if (!consent) {
        throw badRequest('Замена возможна только с согласия клиента: подтвердите согласие');
      }
      const product = tx.get(
        'SELECT id, name, volume_ml, price_kopecks, active FROM products WHERE id = ?',
        replacementProductId
      );
      if (!product) throw badRequest('Товар для замены не найден в каталоге');
      if (!product.active) throw badRequest(`Товар «${product.name}» временно недоступен`);
      if (product.id === item.product_id) throw badRequest('Выберите другой товар для замены');

      const updated = tx.run(
        `UPDATE order_items
            SET status = 'cancelled', cancel_reason = ?, cancelled_at = ?, updated_at = ?
          WHERE id = ? AND order_id = ? AND status <> 'cancelled'`,
        `Замена на «${product.name}»: ${reason}`,
        timestamp,
        timestamp,
        itemId,
        orderId
      );
      if (updated.changes !== 1) throw conflict('Позиция уже отменена');
      tx.run(
        'UPDATE item_assignments SET ended_at = ? WHERE order_item_id = ? AND ended_at IS NULL',
        timestamp,
        itemId
      );

      // Фактически выданный продукт — отдельная позиция, связанная
      // с первоначальной: замена не выглядит продажей доп. товара.
      const lineTotal = product.price_kopecks * item.qty;
      const inserted = tx.run(
        `INSERT INTO order_items
           (order_id, product_id, name_snapshot, volume_ml_snapshot, unit_price_kopecks,
            qty, line_total_kopecks, status, replaces_item_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
        orderId,
        product.id,
        product.name,
        product.volume_ml,
        product.price_kopecks,
        item.qty,
        lineTotal,
        itemId,
        timestamp,
        timestamp
      );
      const newItemId = Number(inserted.lastInsertRowid);

      const difference = lineTotal - item.line_total_kopecks;
      tx.run(
        `INSERT INTO replacements
           (order_id, order_item_id, new_item_id, original_name, new_name,
            original_price_kopecks, new_price_kopecks, difference_kopecks,
            reason, client_consented, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        orderId,
        itemId,
        newItemId,
        item.name_snapshot,
        product.name,
        item.line_total_kopecks,
        lineTotal,
        difference,
        reason,
        user.id,
        timestamp
      );

      // Разница в цене: за более дорогой продукт клиент не доплачивает,
      // за более дешёвый — возвращаем разницу тем же способом (§5).
      if (difference < 0 && payment) {
        finance.insertRefund(tx, {
          orderId,
          itemId,
          kind: 'difference',
          amountKopecks: -difference,
          method: payment.method,
          reason: `Замена «${item.name_snapshot}» → «${product.name}»: возврат разницы`,
          userId: user.id,
        });
        audit.log(tx, {
          userId: user.id,
          action: 'item_refunded',
          entityType: 'order',
          entityId: orderId,
          details: {
            itemId,
            name: item.name_snapshot,
            kind: 'difference',
            amountKopecks: -difference,
            method: payment.method,
            reason: `Замена «${item.name_snapshot}» → «${product.name}»: возврат разницы`,
          },
        });
      }

      audit.log(tx, {
        userId: user.id,
        action: 'item_cancelled',
        entityType: 'order',
        entityId: orderId,
        details: { itemId, name: item.name_snapshot, reason: `Замена на «${product.name}»: ${reason}` },
      });
      audit.log(tx, {
        userId: user.id,
        action: 'replacement_recorded',
        entityType: 'order',
        entityId: orderId,
        details: {
          itemId,
          newItemId,
          originalName: item.name_snapshot,
          newName: product.name,
          originalPriceKopecks: item.line_total_kopecks,
          newPriceKopecks: lineTotal,
          differenceKopecks: difference,
          reason,
          consent: true,
        },
      });

      // Сумма заказа — стоимость активных позиций, но не выше оплаченной:
      // доплату за более дорогую замену клиент не вносит (разницу несёт кафе).
      const activeSum = finance.activeTotal(tx, orderId);
      const paidCap = payment ? payment.amount_kopecks : Infinity;
      const newTotal = Math.min(activeSum, paidCap);
      tx.run(
        'UPDATE orders SET total_kopecks = ?, updated_at = ? WHERE id = ?',
        newTotal,
        timestamp,
        orderId
      );

      return {
        itemId,
        itemName: item.name_snapshot,
        orderStatusAfter: order.status,
        replacedWith: product.name,
        differenceKopecks: difference,
      };
    }

    /* ---------- Возврат стоимости позиции (или отмена без оплаты) ---------- */
    const updated = tx.run(
      `UPDATE order_items
          SET status = 'cancelled', cancel_reason = ?, cancelled_at = ?, updated_at = ?
        WHERE id = ? AND order_id = ? AND status <> 'cancelled'`,
      reason,
      timestamp,
      timestamp,
      itemId,
      orderId
    );
    if (updated.changes !== 1) throw conflict('Позиция уже отменена');
    tx.run(
      'UPDATE item_assignments SET ended_at = ? WHERE order_item_id = ? AND ended_at IS NULL',
      timestamp,
      itemId
    );

    if (payment) {
      // Возврат полной стоимости позиции тем же способом (доп. ТЗ §4).
      finance.insertRefund(tx, {
        orderId,
        itemId,
        kind: 'item',
        amountKopecks: item.line_total_kopecks,
        method: payment.method,
        reason,
        userId: user.id,
      });
      audit.log(tx, {
        userId: user.id,
        action: 'item_refunded',
        entityType: 'order',
        entityId: orderId,
        details: {
          itemId,
          name: item.name_snapshot,
          kind: 'item',
          amountKopecks: item.line_total_kopecks,
          method: payment.method,
          reason,
        },
      });
      tx.run(
        'UPDATE orders SET total_kopecks = ?, updated_at = ? WHERE id = ?',
        Math.min(finance.activeTotal(tx, orderId), payment.amount_kopecks),
        timestamp,
        orderId
      );
    }

    audit.log(tx, {
      userId: user.id,
      action: 'item_cancelled',
      entityType: 'order',
      entityId: orderId,
      details: { itemId, name: item.name_snapshot, reason },
    });

    // Если после отмены все оставшиеся активные позиции готовы — заказ к сборке.
    let orderStatusAfter = order.status;
    if (order.status === 'in_progress') {
      orderStatusAfter = checkAllItemsReady(tx, order, user) || order.status;
    }
    return { itemId, itemName: item.name_snapshot, orderStatusAfter };
  });

  broadcast('orders_changed');
  return getOrderDetail(db, orderId);
}

module.exports = {
  OPEN_ORDER_STATUSES,
  listOrders,
  getOrderDetail,
  createOrder,
  editOrder,
  takeOrder,
  assignItem,
  changeItemStatus,
  assembleOrder,
  issueOrder,
  cancelOrder,
  cancelItem,
};
