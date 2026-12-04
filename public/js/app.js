/**
 * Точка входа SPA: определение режима (настройка / вход / работа),
 * роутинг по хешу, навигация по ролям, уведомления, SSE-синхронизация.
 */

import { api, setCsrf } from './api.js';
import { initTelegram } from './telegram.js';
import { startSse, stopSse } from './sse.js';
import { getState, setState, invalidate } from './store.js';
import { h, clear, toast, navigate, fmtDateTime } from './ui.js';
import { renderLogin, renderSetup } from './views/auth.js';
import * as queueView from './views/queue.js';
import * as orderView from './views/order.js';
import * as newOrderView from './views/newOrder.js';
import * as catalogView from './views/catalog.js';
import * as staffView from './views/staff.js';
import * as dashboardView from './views/dashboard.js';
import * as journalView from './views/journal.js';
import * as financeView from './views/finance.js';

const ALL_ROLES = ['admin', 'waiter', 'barista'];

const routes = [
  { pattern: ['queue'], view: queueView, roles: ALL_ROLES, watch: ['orders', 'staff'], title: 'Очередь' },
  { pattern: ['order', ':id'], view: orderView, roles: ALL_ROLES, watch: ['orders'], title: 'Заказ' },
  { pattern: ['new'], view: newOrderView, roles: ['admin', 'waiter'], watch: ['catalog'], title: 'Новый заказ' },
  { pattern: ['edit', ':id'], view: newOrderView, roles: ['admin', 'waiter'], watch: ['catalog', 'orders'], title: 'Редактирование заказа' },
  { pattern: ['catalog'], view: catalogView, roles: ['admin'], watch: ['catalog'], title: 'Каталог' },
  { pattern: ['staff'], view: staffView, roles: ['admin'], watch: ['staff'], title: 'Сотрудники' },
  { pattern: ['dashboard'], view: dashboardView, roles: ALL_ROLES, watch: ['orders', 'staff'], title: 'Главная' },
  { pattern: ['journal'], view: journalView, roles: ['admin'], watch: ['orders', 'catalog', 'staff', 'audit'], title: 'Журнал' },
  { pattern: ['finance'], view: financeView, roles: ['admin'], watch: ['orders'], title: 'Финансы' },
];

const NAV_BY_ROLE = {
  admin: [
    ['queue', 'Очередь'],
    ['dashboard', 'Главная'],
    ['finance', 'Финансы'],
    ['new', 'Новый заказ'],
    ['catalog', 'Каталог'],
    ['staff', 'Сотрудники'],
    ['journal', 'Журнал'],
  ],
  waiter: [
    ['queue', 'Очередь'],
    ['dashboard', 'Главная'],
    ['new', 'Новый заказ'],
  ],
  barista: [
    ['queue', 'Очередь'],
    ['dashboard', 'Главная'],
  ],
};

const appRoot = () => document.getElementById('app');
let current = null; // { route, params, container }
let mainActive = false;

/* ---------- Режимы приложения ---------- */

async function boot() {
  // Внутри Telegram подключаем Mini App-интеграцию (высота экрана,
  // полноэкранное открытие, защита от случайного закрытия).
  initTelegram();

  try {
    const setup = await api.get('/api/setup/status');
    if (setup.needsSetup) {
      renderSetupMode();
      return;
    }
  } catch (err) {
    renderFatal(err.message);
    return;
  }

  try {
    const me = await api.get('/api/me');
    setCsrf(me.csrfToken);
    setState({ me: me.user });
    await enterMain();
  } catch {
    renderLoginMode();
  }
}

function renderFatal(message) {
  clear(appRoot()).appendChild(
    h(
      'div',
      { class: 'auth-screen' },
      h(
        'div',
        { class: 'auth-card' },
        h('div', { class: 'auth-brand' },
          h('span', { class: 'auth-mark', 'aria-hidden': 'true' }),
          h('span', { class: 'brand-name', text: 'АРОМАТИКА' })
        ),
        h('p', { class: 'field-error', text: message }),
        h('button', { class: 'btn btn-block', text: 'Повторить', onClick: () => location.reload() })
      )
    )
  );
}

function renderLoginMode() {
  mainActive = false;
  stopSse();
  document.getElementById('app-header').classList.add('hidden');
  clear(appRoot());
  renderLogin(appRoot(), {
    onSuccess: async (data) => {
      setCsrf(data.csrfToken);
      setState({ me: data.user });
      await enterMain();
    },
    onNeedSetup: () => renderSetupMode(),
  });
}

function renderSetupMode() {
  mainActive = false;
  stopSse();
  document.getElementById('app-header').classList.add('hidden');
  clear(appRoot());
  renderSetup(appRoot(), {
    onSuccess: async (creds) => {
      try {
        const data = await api.post('/api/login', creds);
        setCsrf(data.csrfToken);
        setState({ me: data.user });
        await enterMain();
      } catch {
        renderLoginMode();
      }
    },
    onDone: () => renderLoginMode(),
  });
}

async function enterMain() {
  mainActive = true;
  document.getElementById('app-header').classList.remove('hidden');
  renderNav();
  renderCurrentUser();
  await loadNotifications();
  startSse({ onEvent: onSseEvent, onStatus: onConnectionStatus });
  if (!location.hash || location.hash === '#' || location.hash === '#/') {
    navigate('#/queue');
  } else {
    route();
  }
}

/* ---------- Навигация ---------- */

function renderNav() {
  const me = getState().me;
  const nav = document.getElementById('app-nav');
  clear(nav);
  const items = NAV_BY_ROLE[me.role] || [];
  for (const [path, label] of items) {
    nav.appendChild(
      h('a', {
        class: 'nav-link',
        href: `#/${path}`,
        text: label,
        dataset: { path },
      })
    );
  }
}

function renderCurrentUser() {
  const me = getState().me;
  const el = document.getElementById('current-user');
  el.textContent = me ? `${me.displayName}` : '';
}

function highlightNav(path) {
  for (const link of document.querySelectorAll('.nav-link')) {
    link.classList.toggle('active', link.dataset.path === path);
  }
}

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  if (!raw) return ['queue'];
  return raw.split('/').filter(Boolean);
}

function matchRoute(segments) {
  for (const route of routes) {
    if (route.pattern.length !== segments.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < route.pattern.length; i += 1) {
      const part = route.pattern[i];
      if (part.startsWith(':')) params[part.slice(1)] = segments[i];
      else if (part !== segments[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return { route, params };
  }
  return null;
}

async function route() {
  if (!mainActive) return;
  const segments = parseHash();
  const matched = matchRoute(segments);

  if (!matched) {
    navigate('#/queue');
    return;
  }
  const { route: r, params } = matched;
  const me = getState().me;

  if (!r.roles.includes(me.role)) {
    toast('Недостаточно прав для этого раздела', 'error');
    navigate('#/queue');
    return;
  }

  highlightNav(r.pattern[0]);
  document.title = `${r.title} — АРОМАТИКА CRM`;

  const container = appRoot();
  if (current && current.route.view.cleanup) {
    try {
      current.route.view.cleanup();
    } catch {
      /* очистка не должна ломать переход */
    }
  }
  clear(container);
  current = { route: r, params, container };
  try {
    await r.view.render(container, params);
  } catch (err) {
    clear(container).appendChild(
      h('div', { class: 'empty-state' },
        h('p', { text: err.message || 'Не удалось загрузить данные' }),
        h('button', { class: 'btn mt-8', text: 'Повторить', onClick: () => route() })
      )
    );
  }
}

/* ---------- События сервера ---------- */

function onConnectionStatus(online) {
  const banner = document.getElementById('connection-banner');
  banner.classList.toggle('hidden', online);
}

async function onSseEvent(evt) {
  if (!mainActive || !current) return;

  const watchMap = {
    orders_changed: 'orders',
    catalog_changed: 'catalog',
    staff_changed: 'staff',
    audit_changed: 'audit',
  };

  if (evt.type === 'notification') {
    if (getState().me && evt.userId === getState().me.id) {
      setState({ unread: (getState().unread || 0) + 1 });
      renderNotifCount();
      toast(evt.notification ? `${evt.notification.title}` : 'Новое уведомление', 'info', 4000);
      if (!document.getElementById('notif-panel').classList.contains('hidden')) {
        await loadNotifications();
        renderNotifPanel();
      }
    }
    return;
  }

  if (evt.type === 'resync') {
    invalidate('catalog', 'staff');
    await loadNotifications();
    if (current && current.route.view.refresh) {
      try {
        await current.route.view.refresh(current.container, current.params);
      } catch {
        /* данные подтянутся при следующем действии */
      }
    }
    return;
  }

  const key = watchMap[evt.type];
  if (key && current.route.watch && current.route.watch.includes(key)) {
    if (key === 'catalog') invalidate('catalog');
    if (key === 'staff') invalidate('staff');
    if (current.route.view.refresh) {
      try {
        await current.route.view.refresh(current.container, current.params);
      } catch {
        /* игнорируем сбой обновления: пользователь может повторить действие */
      }
    }
  }
}

/* ---------- Уведомления ---------- */

async function loadNotifications() {
  try {
    const data = await api.get('/api/notifications?limit=30');
    setState({ notifications: data.notifications, unread: data.unreadCount });
    renderNotifCount();
  } catch {
    /* не блокируем работу из-за уведомлений */
  }
}

function renderNotifCount() {
  const count = getState().unread || 0;
  const el = document.getElementById('notif-count');
  el.textContent = count > 99 ? '99+' : String(count);
  el.classList.toggle('hidden', count === 0);
}

function renderNotifPanel() {
  const panel = document.getElementById('notif-panel');
  clear(panel);
  const list = getState().notifications || [];
  if (list.length === 0) {
    panel.appendChild(h('div', { class: 'notif-empty', text: 'Нет уведомлений' }));
    return;
  }
  for (const n of list) {
    panel.appendChild(
      h(
        'div',
        {
          class: `notif-item ${n.readAt ? '' : 'unread'}`,
          onClick: async () => {
            try {
              if (!n.readAt) await api.post(`/api/notifications/${n.id}/read`);
            } catch {
              /* прочтение не критично */
            }
            panel.classList.add('hidden');
            if (n.orderId) navigate(`#/order/${n.orderId}`);
            await loadNotifications();
          },
        },
        h('div', { class: 'notif-title', text: n.title }),
        h('div', { class: 'notif-body', text: n.body }),
        h('div', { class: 'notif-time', text: fmtDateTime(n.createdAt) })
      )
    );
  }
  panel.appendChild(
    h('button', {
      class: 'btn btn-small btn-block mt-8',
      text: 'Прочитать все',
      onClick: async () => {
        try {
          await api.post('/api/notifications/read-all');
          await loadNotifications();
          renderNotifPanel();
        } catch (err) {
          toast(err.message, 'error');
        }
      },
    })
  );
}

/* ---------- Глобальные обработчики ---------- */

function bindGlobal() {
  window.addEventListener('hashchange', () => {
    route();
  });

  window.addEventListener('auth:lost', () => {
    if (!mainActive) return;
    mainActive = false;
    stopSse();
    setState({ me: null });
    toast('Сессия завершена — войдите снова', 'error');
    renderLoginMode();
  });

  // Сервер отклонил действие по правам (403): если на этом компьютере
  // вошли под другим сотрудником, а вкладка помнит старую роль —
  // синхронизируем состояние и перерисовываем экран.
  window.addEventListener('session:sync', (e) => {
    const next = e.detail && e.detail.user;
    const current = getState().me;
    if (!next || !mainActive) return;
    if (current && current.id === next.id && current.role === next.role) return;
    setState({ me: next });
    toast(`Вы вошли как «${next.displayName}» — экран обновлён`, 'info');
    route();
  });

  document.getElementById('logout-btn').addEventListener('click', async () => {
    try {
      await api.post('/api/logout');
    } catch {
      /* выходим в любом случае */
    }
    mainActive = false;
    stopSse();
    setState({ me: null });
    navigate('#/login');
    renderLoginMode();
  });

  document.getElementById('notif-btn').addEventListener('click', async () => {
    const panel = document.getElementById('notif-panel');
    const willOpen = panel.classList.contains('hidden');
    if (willOpen) {
      await loadNotifications();
      renderNotifPanel();
    }
    panel.classList.toggle('hidden', !willOpen);
  });

  /* Меню разделов (кнопка ☰ в шапке): на узких экранах вкладки
     прячутся в раскрывающийся список. */
  const menuBtn = document.getElementById('menu-btn');
  const headerEl = document.getElementById('app-header');
  function closeMenu() {
    headerEl.classList.remove('nav-open');
    menuBtn.setAttribute('aria-expanded', 'false');
  }
  menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = headerEl.classList.toggle('nav-open');
    menuBtn.setAttribute('aria-expanded', String(open));
  });
  document.getElementById('app-nav').addEventListener('click', (e) => {
    if (e.target.closest('.nav-link')) closeMenu();
  });
  document.addEventListener('click', (e) => {
    if (!headerEl.contains(e.target)) closeMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu();
  });

  document.addEventListener('click', (e) => {
    const panel = document.getElementById('notif-panel');
    if (
      !panel.classList.contains('hidden') &&
      !panel.contains(e.target) &&
      e.target.id !== 'notif-btn' &&
      !document.getElementById('notif-btn').contains(e.target)
    ) {
      panel.classList.add('hidden');
    }
  });
}

bindGlobal();
boot();
