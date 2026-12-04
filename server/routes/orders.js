'use strict';

/** Маршруты заказов: очередь, карточка, действия жизненного цикла. */

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const { badRequest } = require('../lib/http');
const { pathId } = require('../lib/validate');
const orders = require('../services/orders');
const finance = require('../services/finance');

const STATUSES = ['new', 'in_progress', 'awaiting_assembly', 'ready_for_pickup', 'issued', 'cancelled'];

function parseStatuses(query) {
  if (!query.status) return undefined;
  const list = String(query.status)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of list) {
    if (!STATUSES.includes(s)) throw badRequest('Некорректный статус в запросе');
  }
  return list;
}

function createOrdersRouter(db) {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/', (req, res) => {
    res.json({ orders: orders.listOrders(db, { statuses: parseStatuses(req.query) }) });
  });

  router.get('/:id', (req, res) => {
    res.json(orders.getOrderDetail(db, pathId(req.params.id, 'номер заказа')));
  });

  // Оформление заказа: официант и администратор.
  router.post('/', requireRole('waiter', 'admin'), (req, res) => {
    res.status(201).json(orders.createOrder(db, req.user, req.body));
  });

  // Изменение состава до оплаты и взятия: создатель или админ.
  router.patch('/:id', (req, res) => {
    res.json(orders.editOrder(db, req.user, pathId(req.params.id, 'номер заказа'), req.body));
  });

  // Приём оплаты: официант (по своим заказам) или администратор (доп. ТЗ §2–§3).
  router.post('/:id/pay', requireRole('waiter', 'admin'), (req, res) => {
    const id = pathId(req.params.id, 'номер заказа');
    finance.payOrder(db, req.user, id, req.body || {});
    res.json(orders.getOrderDetail(db, id));
  });

  // Взятие заказа в работу: бариста и администратор.
  router.post('/:id/take', requireRole('barista', 'admin'), (req, res) => {
    res.json(orders.takeOrder(db, req.user, pathId(req.params.id, 'номер заказа'), req.body || {}));
  });

  // Распределение позиций: ответственный или администратор.
  router.post('/:id/items/:itemId/assign', (req, res) => {
    res.json(
      orders.assignItem(
        db,
        req.user,
        pathId(req.params.id, 'номер заказа'),
        pathId(req.params.itemId, 'позиция'),
        req.body
      )
    );
  });

  // Статус позиции: исполнитель, ответственный, администратор.
  router.post('/:id/items/:itemId/status', (req, res) => {
    res.json(
      orders.changeItemStatus(
        db,
        req.user,
        pathId(req.params.id, 'номер заказа'),
        pathId(req.params.itemId, 'позиция'),
        req.body
      )
    );
  });

  // Отмена позиции: ответственный или администратор.
  router.post('/:id/items/:itemId/cancel', (req, res) => {
    res.json(
      orders.cancelItem(
        db,
        req.user,
        pathId(req.params.id, 'номер заказа'),
        pathId(req.params.itemId, 'позиция'),
        req.body
      )
    );
  });

  // Подтверждение сборки: ответственный или администратор.
  router.post('/:id/assemble', (req, res) => {
    res.json(orders.assembleOrder(db, req.user, pathId(req.params.id, 'номер заказа')));
  });

  // Фактическая выдача: официант или администратор.
  router.post('/:id/issue', requireRole('waiter', 'admin'), (req, res) => {
    res.json(orders.issueOrder(db, req.user, pathId(req.params.id, 'номер заказа')));
  });

  // Отмена заказа: только администратор, с причиной.
  router.post('/:id/cancel', requireRole('admin'), (req, res) => {
    res.json(orders.cancelOrder(db, req.user, pathId(req.params.id, 'номер заказа'), req.body));
  });

  return router;
}

module.exports = { createOrdersRouter };
