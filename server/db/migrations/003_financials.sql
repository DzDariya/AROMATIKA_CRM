-- 003_financials.sql — оплата, возвраты и замены (дополнение к ТЗ, разделы 2–7).
-- Денежные значения хранятся целыми копейками (INTEGER).
-- Оплата заказа только полная: уникальный индекс по order_id исключает
-- частичные и повторные оплаты.

-- Приём оплаты: заказ — одна полная оплата.
CREATE TABLE payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks >= 0),
  method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'sbp')),
  paid_by INTEGER NOT NULL REFERENCES users(id),
  paid_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_payments_paid_at ON payments(paid_at);

-- Замена позиции: первоначальная позиция и фактически выданный товар
-- сохраняются отдельными записями, чтобы замена не считалась продажей
-- дополнительного продукта.
CREATE TABLE replacements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  new_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  new_name TEXT NOT NULL,
  original_price_kopecks INTEGER NOT NULL,
  new_price_kopecks INTEGER NOT NULL,
  difference_kopecks INTEGER NOT NULL,
  reason TEXT NOT NULL,
  client_consented INTEGER NOT NULL DEFAULT 0 CHECK (client_consented IN (0, 1)),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_replacements_order ON replacements(order_id);

-- Возвраты: полный (отмена заказа), по позиции и разницы при замене.
-- Способ оплаты копируется из оплаты — возврат тем же способом.
CREATE TABLE refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  order_item_id INTEGER REFERENCES order_items(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('full', 'item', 'difference')),
  amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
  method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'sbp')),
  reason TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_refunds_order ON refunds(order_id);
CREATE INDEX idx_refunds_created ON refunds(created_at);

-- Связь позиции-замены с первоначальной позицией заказа.
ALTER TABLE order_items ADD COLUMN replaces_item_id INTEGER REFERENCES order_items(id);
