'use strict';

/**
 * Операционная панель и статистика (ТЗ §10).
 * Финансовые показатели не считаются: правила оплаты не согласованы,
 * статус «Выдан» не считается подтверждением оплаты (раздел 11 ТЗ).
 * Здесь — только операционные данные: заказы, статусы, загрузка, популярность.
 */

const { OPEN_ORDER_STATUSES } = require('./orders');

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

function addDays(date, days) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

/** Данные главной панели. */
function getDashboard(db) {
  const counts = {};
  for (const status of OPEN_ORDER_STATUSES) {
    counts[status] = db.get('SELECT COUNT(*) AS c FROM orders WHERE status = ?', status).c;
  }
  const todayStart = startOfToday();
  counts.issuedToday = db.get(
    "SELECT COUNT(*) AS c FROM orders WHERE status = 'issued' AND issued_at >= ?",
    todayStart
  ).c;
  counts.cancelledToday = db.get(
    "SELECT COUNT(*) AS c FROM orders WHERE status = 'cancelled' AND cancelled_at >= ?",
    todayStart
  ).c;

  const recentRows = db.all(
    `SELECT o.id, o.number, o.status, o.total_kopecks, o.item_count, o.created_at, o.issued_at,
            cu.display_name AS created_by_name, ru.display_name AS responsible_name
       FROM orders o
       LEFT JOIN users cu ON cu.id = o.created_by
       LEFT JOIN users ru ON ru.id = o.responsible_id
      ORDER BY o.id DESC
      LIMIT 15`
  );

  const load = require('./staff').getLoad(db);

  return {
    counts,
    recent: recentRows.map((r) => ({
      id: r.id,
      number: r.number,
      status: r.status,
      totalKopecks: r.total_kopecks,
      itemCount: r.item_count,
      createdAt: r.created_at,
      issuedAt: r.issued_at,
      createdBy: r.created_by_name,
      responsible: r.responsible_name,
    })),
    load,
  };
}

/**
 * Операционная статистика за период (по умолчанию 14 дней):
 * количество заказов по дням, распределение по статусам,
 * отмены, популярность позиций. Без денежных показателей.
 */
function getStats(db, { from, to } = {}) {
  const toDate = to ? new Date(to) : new Date();
  if (Number.isNaN(toDate.getTime())) toDate.setTime(Date.now());
  const fromDate = from ? new Date(from) : addDays(toDate, -13);
  if (Number.isNaN(fromDate.getTime())) fromDate.setTime(addDays(toDate, -13).getTime());
  const fromIso = fromDate.toISOString();
  const toIso = new Date(toDate.getTime() + 24 * 3600 * 1000 - 1).toISOString();

  // Заказы по дням.
  const byDayRows = db.all(
    `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS c
       FROM orders
      WHERE created_at >= ? AND created_at <= ?
      GROUP BY day
      ORDER BY day`,
    fromIso,
    toIso
  );

  // Распределение по статусам за период (по времени создания).
  const byStatusRows = db.all(
    `SELECT status, COUNT(*) AS c FROM orders
      WHERE created_at >= ? AND created_at <= ?
      GROUP BY status`,
    fromIso,
    toIso
  );

  // Популярность позиций по количеству проданных единиц (без денежных показателей).
  const topItems = db.all(
    `SELECT i.name_snapshot AS name, SUM(i.qty) AS qty, COUNT(DISTINCT i.order_id) AS orders
       FROM order_items i
       JOIN orders o ON o.id = i.order_id
      WHERE o.created_at >= ? AND o.created_at <= ? AND i.status <> 'cancelled'
      GROUP BY i.name_snapshot
      ORDER BY qty DESC
      LIMIT 15`,
    fromIso,
    toIso
  );

  const totalOrders = byStatusRows.reduce((sum, r) => sum + r.c, 0);
  const cancelled = byStatusRows.find((r) => r.status === 'cancelled')?.c || 0;
  const issued = byStatusRows.find((r) => r.status === 'issued')?.c || 0;

  return {
    from: fromIso,
    to: toIso,
    totalOrders,
    issued,
    cancelled,
    byDay: byDayRows.map((r) => ({ day: r.day, count: r.c })),
    byStatus: byStatusRows.map((r) => ({ status: r.status, count: r.c })),
    topItems: topItems.map((r) => ({ name: r.name, qty: r.qty, orders: r.orders })),
  };
}

module.exports = { getDashboard, getStats };
