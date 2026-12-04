'use strict';

/**
 * Журналирование. Информация — в консоль, важные ошибки — дополнительно
 * в logs/error.log с датой и временем.
 */

const fs = require('node:fs');
const path = require('node:path');

const LOGS_DIR = path.join(__dirname, '..', '..', 'logs');
const ERROR_LOG = path.join(LOGS_DIR, 'error.log');

function stamp() {
  return new Date().toISOString();
}

function info(message, meta) {
  const suffix = meta === undefined ? '' : ` ${JSON.stringify(meta)}`;
  console.log(`[${stamp()}] INFO  ${message}${suffix}`);
}

function warn(message, meta) {
  const suffix = meta === undefined ? '' : ` ${JSON.stringify(meta)}`;
  console.warn(`[${stamp()}] WARN  ${message}${suffix}`);
}

function error(message, meta) {
  const suffix = meta === undefined ? '' : ` ${JSON.stringify(meta)}`;
  console.error(`[${stamp()}] ERROR ${message}${suffix}`);
  try {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    const line =
      meta === undefined
        ? `[${stamp()}] ERROR ${message}\n`
        : `[${stamp()}] ERROR ${message} ${JSON.stringify(meta)}\n`;
    fs.appendFileSync(ERROR_LOG, line, 'utf8');
  } catch (writeErr) {
    console.error(`Не удалось записать в журнал ошибок: ${writeErr.message}`);
  }
}

module.exports = { info, warn, error };
