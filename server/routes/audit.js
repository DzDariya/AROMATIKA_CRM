'use strict';

/** Журнал действий — только администратор (ТЗ §8.2). */

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const audit = require('../services/audit');

function createAuditRouter(db) {
  const router = express.Router();
  router.use(requireAuth, requireRole('admin'));

  router.get('/', (req, res) => {
    res.json({
      entries: audit.listAudit(db, {
        limit: req.query.limit,
        userId: req.query.userId ? Number(req.query.userId) : undefined,
        entityType: req.query.entityType || undefined,
        entityId: req.query.entityId ? Number(req.query.entityId) : undefined,
      }),
    });
  });

  return router;
}

module.exports = { createAuditRouter };
