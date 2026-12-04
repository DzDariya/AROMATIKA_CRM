'use strict';

/** Маршруты сотрудников: список для назначений, управление, загрузка. */

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const { pathId } = require('../lib/validate');
const staff = require('../services/staff');

function createStaffRouter(db) {
  const router = express.Router();
  router.use(requireAuth);

  // Базовый список для назначений и отображения (все роли).
  router.get('/', (req, res) => {
    res.json({ users: staff.listBasic(db) });
  });

  // Загрузка бариста (все роли — для информации в очереди).
  router.get('/load', (req, res) => {
    res.json({ load: staff.getLoad(db) });
  });

  const adminOnly = requireRole('admin');

  // Полный список для управления — только администратор.
  router.get('/manage', adminOnly, (req, res) => {
    res.json({ users: staff.listManaged(db) });
  });

  router.post('/', adminOnly, (req, res) => {
    res.status(201).json(staff.createUser(db, req.user, req.body));
  });

  router.patch('/:id', adminOnly, (req, res) => {
    res.json(staff.updateUser(db, req.user, pathId(req.params.id), req.body));
  });

  return router;
}

module.exports = { createStaffRouter };
