'use strict';

/**
 * SSE: сервер сообщает рабочим местам об изменениях данных.
 * Клиент при получении события перезапрашивает данные, а при разрыве
 * соединения автоматически переподключается и делает полную синхронизацию.
 */

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { hub } = require('../services/events');
const logger = require('../lib/logger');

const HEARTBEAT_MS = 25_000;

function createEventsRouter(db) {
  const router = express.Router();

  router.get('/', requireAuth, (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');

    let closed = false;
    const onUpdate = (payload) => {
      if (closed) return;
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch (err) {
        cleanup();
      }
    };

    const heartbeat = setInterval(() => {
      if (closed) return;
      try {
        res.write(': ping\n\n');
      } catch {
        cleanup();
      }
    }, HEARTBEAT_MS);

    function cleanup() {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      hub.off('update', onUpdate);
    }

    hub.on('update', onUpdate);
    req.on('close', cleanup);
    res.on('close', cleanup);
  });

  return router;
}

module.exports = { createEventsRouter };
