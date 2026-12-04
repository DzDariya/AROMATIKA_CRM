/**
 * Небольшое общее состояние клиентского приложения:
 * текущий сотрудник, кэш каталога и списка сотрудников, уведомления.
 */

const state = {
  me: null,
  catalog: null,
  staff: null,
  notifications: [],
  unread: 0,
};

const listeners = new Set();

export function getState() {
  return state;
}

export function setState(patch) {
  Object.assign(state, patch);
  for (const fn of listeners) fn(state);
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function invalidate(...keys) {
  for (const key of keys) state[key] = null;
}
