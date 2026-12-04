'use strict';

/**
 * Фабрика Express-приложения. Принимает подключение к БД —
 * это позволяет запускать сервер и тесты с разными базами.
 */

const path = require('node:path');
const express = require('express');

const config = require('./config');
const { sessionMiddleware } = require('./middleware/auth');
const { csrfProtection } = require('./middleware/csrf');
const { notFoundHandler, errorHandler } = require('./middleware/errors');

const { createSystemRouter } = require('./routes/system');
const { createAuthRouter } = require('./routes/auth');
const { createCatalogRouter } = require('./routes/catalog');
const { createOrdersRouter } = require('./routes/orders');
const { createStaffRouter } = require('./routes/staff');
const { createDashboardRouter } = require('./routes/dashboard');
const { createNotificationsRouter } = require('./routes/notifications');
const { createAuditRouter } = require('./routes/audit');
const { createEventsRouter } = require('./routes/events');
const { createFinanceRouter } = require('./routes/finance');

function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  // Доверяем локальному прокси отсутствует: req.ip берём как есть.
  app.set('trust proxy', false);

  app.use(express.json({ limit: '256kb' }));
  app.use(sessionMiddleware(db));
  app.use(csrfProtection);

  const api = express.Router();
  api.use(createSystemRouter(db));
  api.use(createAuthRouter(db));
  api.use('/catalog', createCatalogRouter(db));
  api.use('/orders', createOrdersRouter(db));
  api.use('/staff', createStaffRouter(db));
  api.use('/dashboard', createDashboardRouter(db));
  api.use('/notifications', createNotificationsRouter(db));
  api.use('/audit', createAuditRouter(db));
  api.use('/events', createEventsRouter(db));
  api.use('/finance', createFinanceRouter(db));

  app.use('/api', api);

  // Статический фронтенд.
  const publicDir = path.join(config.root, 'public');
  app.use(express.static(publicDir, { index: 'index.html', extensions: ['html'] }));

  // SPA-фолбэк: любой не-API маршрут отдаёт index.html.
  app.get(/^\/(?!api\/).*/, (req, res, next) => {
    res.sendFile(path.join(publicDir, 'index.html'), (err) => {
      if (err) next(err);
    });
  });

  app.use('/api', notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
