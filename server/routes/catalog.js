'use strict';

/** Маршруты каталога: чтение — всем авторизованным, изменение — админу. */

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const { pathId } = require('../lib/validate');
const catalog = require('../services/catalog');

function createCatalogRouter(db) {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/', (req, res) => {
    res.json(catalog.getCatalog(db));
  });

  const adminOnly = requireRole('admin');

  router.post('/categories', adminOnly, (req, res) => {
    res.status(201).json(catalog.createCategory(db, req.user, req.body));
  });
  router.patch('/categories/:id', adminOnly, (req, res) => {
    res.json(catalog.updateCategory(db, req.user, pathId(req.params.id), req.body));
  });

  router.post('/products', adminOnly, (req, res) => {
    res.status(201).json(catalog.createProduct(db, req.user, req.body));
  });
  router.patch('/products/:id', adminOnly, (req, res) => {
    res.json(catalog.updateProduct(db, req.user, pathId(req.params.id), req.body));
  });

  router.post('/addons', adminOnly, (req, res) => {
    res.status(201).json(catalog.createAddon(db, req.user, req.body));
  });
  router.patch('/addons/:id', adminOnly, (req, res) => {
    res.json(catalog.updateAddon(db, req.user, pathId(req.params.id), req.body));
  });

  return router;
}

module.exports = { createCatalogRouter };
