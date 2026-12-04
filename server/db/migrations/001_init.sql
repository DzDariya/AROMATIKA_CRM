-- 001_init.sql — начальная схема CRM «АРОМАТИКА».
-- Денежные значения хранятся целыми копейками (INTEGER).

-- Пользователи и роли: admin, waiter (официант), barista (бариста).
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'waiter', 'barista')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Серверные сессии: в cookie передаётся случайный токен,
-- в базе хранится его SHA-256 хеш и CSRF-токен.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

-- Учёт попыток входа для ограничения количества попыток.
CREATE TABLE login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL,
  ip TEXT NOT NULL,
  success INTEGER NOT NULL CHECK (success IN (0, 1)),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_login_attempts_login ON login_attempts(login, created_at);

-- Каталог.
CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  name TEXT NOT NULL,
  volume_ml INTEGER,
  price_kopecks INTEGER NOT NULL CHECK (price_kopecks >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_products_category ON products(category_id);

CREATE TABLE addons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  price_kopecks INTEGER NOT NULL CHECK (price_kopecks >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Заказы. Номер — сквозной порядковый номер, назначается в транзакции.
-- Итоговая сумма рассчитывается сервером и хранится в копейках.
CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number INTEGER NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (
    status IN ('new', 'in_progress', 'awaiting_assembly', 'ready_for_pickup', 'issued', 'cancelled')
  ),
  created_by INTEGER NOT NULL REFERENCES users(id),
  responsible_id INTEGER REFERENCES users(id),
  total_kopecks INTEGER NOT NULL CHECK (total_kopecks >= 0),
  item_count INTEGER NOT NULL,
  note TEXT,
  cancel_reason TEXT,
  cancelled_by INTEGER REFERENCES users(id),
  request_id TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  taken_at TEXT,
  assembled_at TEXT,
  issued_at TEXT,
  cancelled_at TEXT
);
CREATE INDEX idx_orders_status ON orders(status, created_at);
CREATE INDEX idx_orders_created ON orders(created_at);

-- Позиции заказа. Название и цена фиксируются снимком на момент создания,
-- поэтому изменения каталога не меняют уже оформленные заказы.
CREATE TABLE order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id),
  name_snapshot TEXT NOT NULL,
  volume_ml_snapshot INTEGER,
  unit_price_kopecks INTEGER NOT NULL CHECK (unit_price_kopecks >= 0),
  qty INTEGER NOT NULL CHECK (qty > 0),
  line_total_kopecks INTEGER NOT NULL CHECK (line_total_kopecks >= 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'in_progress', 'ready', 'cancelled')),
  assignee_id INTEGER REFERENCES users(id),
  assigned_at TEXT,
  started_at TEXT,
  finished_at TEXT,
  cancelled_at TEXT,
  cancel_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_order_items_assignee ON order_items(assignee_id, status);

-- Добавки позиции заказа со снимками названия и цены.
CREATE TABLE order_item_addons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  addon_id INTEGER REFERENCES addons(id),
  name_snapshot TEXT NOT NULL,
  price_kopecks INTEGER NOT NULL CHECK (price_kopecks >= 0)
);
CREATE INDEX idx_item_addons_item ON order_item_addons(order_item_id);

-- История назначений исполнителей позиций.
CREATE TABLE item_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  assignee_id INTEGER NOT NULL REFERENCES users(id),
  assigned_by INTEGER NOT NULL REFERENCES users(id),
  assigned_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX idx_assignments_item ON item_assignments(order_item_id);
CREATE INDEX idx_assignments_open ON item_assignments(assignee_id, ended_at);
-- Гарантия: у позиции не может быть двух незакрытых назначений одновременно.
CREATE UNIQUE INDEX idx_assignments_one_open
  ON item_assignments(order_item_id) WHERE ended_at IS NULL;

-- Внутренние уведомления.
CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_notifications_user ON notifications(user_id, read_at, created_at);

-- Журнал действий.
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id INTEGER,
  details TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_created ON audit_log(created_at);
CREATE INDEX idx_audit_entity ON audit_log(entity_type, entity_id);
