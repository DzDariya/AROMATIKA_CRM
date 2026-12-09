'use strict';

/**
 * Точка входа CRM «АРОМАТИКА».
 * Открывает базу данных, применяет миграции, заполняет каталог
 * при первом запуске и запускает HTTP-сервер для рабочих мест
 * локальной сети.
 */

const config = require('./config');
const logger = require('./lib/logger');
const { openDatabase } = require('./db/connection');
const { migrate } = require('./db/migrate');
const { seedCatalog } = require('./db/seed');
const { seedDemo } = require('./demo/seed');
const { createApp } = require('./app');

function main() {
  logger.info('Запуск CRM «АРОМАТИКА»', {
    node: process.version,
    dbPath: config.dbPath,
    host: config.host,
    port: config.port,
  });

  const db = openDatabase(config.dbPath);
  const applied = migrate(db);
  if (applied.length > 0) logger.info('Применены миграции', { applied });

  const seeded = seedCatalog(db);
  if (!seeded.skipped) {
    logger.info('Каталог заполнен по ТЗ', {
      categories: seeded.categories,
      products: seeded.products,
      addons: seeded.addons,
    });
  }

  const app = createApp(db);
  const server = app.listen(config.port, config.host, () => {
    const where =
      config.host === '0.0.0.0' || config.host === '::'
        ? `http://<IP-адрес-этого-компьютера>:${config.port}`
        : `http://${config.host}:${config.port}`;
    logger.info(`CRM запущена. Рабочие места подключаются по адресу: ${where}`);
    if (db.get('SELECT COUNT(*) AS c FROM users').c === 0) {
      logger.info('Сотрудников нет — откройте адрес выше для первоначальной настройки.');
    }

    // Публичное демо: свежая база заполняется учебными данными,
    // чтобы показ не открывался пустым. Ошибки не мешают запуску.
    if (config.demoMode) {
      seedDemo({
        baseUrl: `http://127.0.0.1:${config.port}`,
        login: config.demoLogin,
        password: config.demoPassword,
      }).catch((err) => {
        logger.error('Не удалось создать демо-данные', { message: err.message });
      });
    }
  });

  server.on('error', (err) => {
    logger.error('Ошибка запуска сервера', { message: err.message, code: err.code });
    process.exitCode = 1;
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Получен сигнал ${signal}, завершаем работу…`);
    server.close(() => {
      try {
        db.close();
      } catch {
        /* база уже закрыта */
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
