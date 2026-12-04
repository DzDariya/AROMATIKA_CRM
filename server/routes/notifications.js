'use strict';

/** Внутренние уведомления текущего сотрудника. */

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { notFound } = require('../lib/http');
const { pathId } = require('../lib/validate');
const notifications = require('../services/notifications');

function createNotificationsRouter(db) {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/', (req, res) => {
    const unreadOnly = req.query.unread === '1' || req.query.unread === 'true';
    res.json({
      notifications: notifications.listForUser(db, req.user.id, { unreadOnly }),
      unreadCount: notifications.unreadCount(db, req.user.id),
    });
  });

  router.post('/:id/read', (req, res) => {
    const ok = notifications.markRead(db, req.user.id, pathId(req.params.id));
    if (!ok) throw notFound('Уведомление не найдено');
    res.json({ unreadCount: notifications.unreadCount(db, req.user.id) });
  });

  router.post('/read-all', (req, res) => {
    const changed = notifications.markAllRead(db, req.user.id);
    res.json({ changed, unreadCount: notifications.unreadCount(db, req.user.id) });
  });

  return router;
}

module.exports = { createNotificationsRouter };
