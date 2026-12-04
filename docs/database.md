# База данных

Файл: `data/aromatika.db` (путь настраивается `DB_PATH` в `.env`).
Движок: SQLite через встроенный `node:sqlite`, режим WAL.

## Настройки подключения

Устанавливаются при открытии (`server/db/connection.js`):

| Прагма | Значение | Зачем |
|---|---|---|
| `journal_mode` | `WAL` | параллельное чтение и запись |
| `foreign_keys` | `ON` | ссылочная целостность |
| `busy_timeout` | `5000` | ожидание занятой базы |
| `synchronous` | `NORMAL` | баланс надёжности и скорости в WAL |

Транзакции: `BEGIN IMMEDIATE` с повторами при `SQLITE_BUSY`
(задержки 20/40/80/150/300 мс). Повторы безопасны: критические
переходы дополнительно защищены условными `UPDATE`.

## Таблицы

Схема целиком: `server/db/migrations/001_init.sql`.

### `schema_migrations`
Применённые миграции (`id`, `applied_at`). Миграции выполняются по
порядку, одна — один файл в `server/db/migrations/`.

### `users`
Сотрудники. Роли: `admin`, `waiter`, `barista`.
- `login` — уникальный логин;
- `password_hash` — `scrypt:<N>:<salt>:<hash>`;
- `active` — отключённый сотрудник не входит;
- `display_name`, `created_at`, `updated_at`.

### `sessions`
Сессии cookie. `token_hash` = SHA-256 токена из cookie, `csrf_token`,
`expires_at`, `created_at`. Очистка просроченных — при старте.

### `login_attempts`
История неудачных входов для ограничения попыток:
`login`, `created_at`, `ip`. Учитываются записи за последние 10 минут;
5 неудач → 429.

### `categories`, `products`, `addons`
Каталог. Цены — `price_kopecks INTEGER` (копейки).
`active` — отключение без удаления, `sort_order` — порядок,
`created_at`, `updated_at`. Товар ссылается на категорию (`foreign key`).

### `orders`
- `id` — первичный ключ;
- `number` — сквозной порядковый номер заказа, уникален, назначается
  в транзакции `MAX(number)+1`;
- `status` — `new | in_progress | awaiting_assembly | ready_for_pickup | issued | cancelled`;
- `request_id` — уникальный идентификатор клиентской попытки создания
  (защита от двойного клика);
- `total_kopecks` — сумма, посчитанная сервером;
- `service_format` — формат обслуживания (решение владельца от
  04.12.2026): `hall` — в зале, `takeaway` — с собой;
  `NULL` — заказы, созданные до появления поля. Миграция
  `002_order_service_format.sql`;
- `created_by`, `responsible_id`, `issued_at`, `cancelled_at`,
  `cancel_reason`, `note`, `created_at`, `updated_at`.

### `order_items`
Позиция заказа — снимок товара:
- `product_id` (ссылка), `name_snapshot`, `volume_ml_snapshot`,
  `unit_price_kopecks`, `qty`, `line_total_kopecks`;
- `status` — `pending | in_progress | ready | cancelled`;
- `replaces_item_id` — ссылка на первоначальную позицию, которую
  заменили (NULL — обычная позиция). Фактически выданный товар при
  замене хранится отдельной строкой, чтобы замена не считалась
  продажей дополнительного продукта. Миграция `003_financials.sql`;
- `cancel_reason`, `created_at`, `updated_at`.

### `order_item_addons`
Снимки добавок позиции: `name_snapshot`, `price_kopecks`.

### `item_assignments`
История распределения: `order_item_id`, `assignee_id`, `assigned_by`,
`assigned_at`, `ended_at` (NULL — текущее назначение).
Уникальный частичный индекс `idx_assignments_one_open`
(`WHERE ended_at IS NULL`) гарантирует одного открытого исполнителя.

### `notifications`
Внутренние уведомления: `user_id`, `order_id`, `title`, `body`,
`read_at`, `created_at`.

### `audit_log`
Журнал действий: `user_id`, `action`, `entity_type`, `entity_id`,
`details` (JSON), `created_at`. Просмотр — только администратор.

## Финансовые таблицы (миграция `003_financials.sql`)

Дополнение к ТЗ «Оплата, возвраты и замены». Денежные значения —
целые копейки (`INTEGER`).

### `payments`
Оплата заказа — **только полная, один раз**:
- `order_id` — **UNIQUE**: частичные и повторные оплаты невозможны;
- `amount_kopecks` (≥ 0), `method` — `cash | card | sbp`;
- `paid_by` (сотрудник), `paid_at`, `created_at`.

### `refunds`
Возвраты — всегда тем же способом, что и оплата:
- `kind` — `full` (полный, при отмене заказа), `item` (стоимость
  позиции), `difference` (разница при замене на дешевле);
- `amount_kopecks` (> 0), `method`, `reason`;
- `order_id`, `order_item_id` (для позиционных возвратов),
  `created_by`, `created_at`.

### `replacements`
Замена позиции с согласия клиента:
- `order_item_id` — первоначальная позиция, `new_item_id` —
  фактически выданный товар (обе остаются в `order_items`);
- `original_name`, `new_name`, `original_price_kopecks`,
  `new_price_kopecks`, `difference_kopecks` (> 0 — клиент не доплачивает,
  < 0 — разница возвращена автоматически);
- `reason`, `client_consented`, `created_by`, `created_at`.

Правило итоговой суммы заказа: `total_kopecks` = стоимость активных
позиций, но **не выше оплаченной суммы** — доплата за более дорогую
замену не взимается, излишек несёт кафе.

## Индексы

- `idx_orders_status_created` — очередь по статусам;
- `idx_orders_number` — уникальный номер;
- `idx_order_items_order` — позиции заказа;
- `idx_item_assignments_open` — открытые назначения;
- `idx_notifications_user_unread` — счётчик непрочитанных;
- `idx_audit_entity` — история заказа;
- `idx_login_attempts_login` — лимит входов;
- `idx_payments_paid_at`, `idx_refunds_order`, `idx_refunds_created`,
  `idx_replacements_order` — финансовая статистика и история.

## Резервное копирование

См. `docs/backup.md`. Кратко: `npm run backup` (VACUUM INTO —
согласованный снимок без остановки сервера), восстановление —
`npm run restore -- <файл>` при остановленном сервере.
