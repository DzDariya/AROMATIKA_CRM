/**
 * Клиент API: JSON-запросы, CSRF-заголовок, обработка ошибок связи.
 */

let csrfToken = null;

export function setCsrf(token) {
  csrfToken = token;
}

export function getCsrf() {
  return csrfToken;
}

export class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request(method, path, body, allowRetry = true) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;

  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'Нет связи с сервером', 'NETWORK');
  }

  if (res.status === 204) return null;

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('auth:lost'));
    throw new ApiError(401, (data && data.error) || 'Требуется вход в систему', 'UNAUTHORIZED');
  }

  if (res.status === 403 && allowRetry && data && /CSRF/i.test(data.error || '')) {
    // Токен устарел (например, после перезапуска вкладки) — обновляем и повторяем один раз.
    try {
      const me = await request('GET', '/api/me', undefined, false);
      csrfToken = me.csrfToken;
    } catch {
      window.dispatchEvent(new CustomEvent('auth:lost'));
      throw new ApiError(401, 'Требуется вход в систему', 'UNAUTHORIZED');
    }
    return request(method, path, body, false);
  }

  if (res.status === 403 && data && data.code === 'FORBIDDEN') {
    // Отказ по правам: уточняем, от чьего имени пришёл запрос, —
    // вкладка могла показывать устаревшую роль после входа другого
    // сотрудника на этом же компьютере.
    let me = null;
    try {
      me = await request('GET', '/api/me', undefined, false);
      csrfToken = me.csrfToken;
      window.dispatchEvent(new CustomEvent('session:sync', { detail: { user: me.user } }));
    } catch {
      /* не удалось уточнить — отдаём исходное сообщение */
    }
    const who = me && me.user ? ` — вы вошли как «${me.user.displayName}»` : '';
    throw new ApiError(403, `${data.error || 'Недостаточно прав'}${who}`, 'FORBIDDEN');
  }

  if (!res.ok) {
    throw new ApiError(res.status, (data && data.error) || 'Ошибка запроса', data && data.code);
  }
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body === undefined ? {} : body),
  patch: (path, body) => request('PATCH', path, body === undefined ? {} : body),
};
