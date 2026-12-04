'use strict';

/** Главная панель и операционная статистика. */

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const stats = require('../services/stats');
const { badRequest } = require('../lib/http');

function parseDate(value, field) {
  if (!value) return undefined;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw badRequest(`Некорректная дата «${field}»`);
  return d;
}

function createDashboardRouter(db) {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/', (req, res) => {
    res.json(stats.getDashboard(db));
  });

  router.get('/stats', (req, res) => {
    res.json(
      stats.getStats(db, {
        from: parseDate(req.query.from, 'from'),
        to: parseDate(req.query.to, 'to'),
      })
    );
  });

  return router;
}

module.exports = { createDashboardRouter };
