-- Формат обслуживания заказа (решение владельца от 04.12.2026):
--   'hall'     — в зале;
--   'takeaway' — с собой.
-- NULL — заказы, созданные до появления поля (формат не указан).
ALTER TABLE orders ADD COLUMN service_format TEXT;
