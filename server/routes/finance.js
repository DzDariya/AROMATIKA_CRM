'use strict';

/**
 * Финансовая статистика и история операций (доп. ТЗ §6–§7).
 * Только администратор: официантам и бариста разделы статистики
 * не показываются.
 */

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const finance = require('../services/finance');

function createFinanceRouter(db) {
  const router = express.Router();
  router.use(requireAuth, requireRole('admin'));

  router.get('/', (req, res) => {
    const raw = Number(req.query.limit);
    const operationLimit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 500) : undefined;
    res.json(finance.getFinance(db, { operationLimit }));
  });

  return router;
}

module.exports = { createFinanceRouter };
