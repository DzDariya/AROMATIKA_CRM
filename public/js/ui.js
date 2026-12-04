/**
 * Утилиты интерфейса: создание элементов, форматирование, тосты,
 * модальные окна, подписи статусов.
 */

/* ---------- DOM ---------- */

export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'dataset') {
      Object.assign(node.dataset, value);
    } else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  appendChildren(node, children);
  return node;
}

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) appendChildren(node, child);
    else if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/* ---------- Форматирование ---------- */

const moneyFmt = new Intl.NumberFormat('ru-RU');

export function fmtMoney(kopecks) {
  return `${moneyFmt.format(Math.round(kopecks / 100))} ₽`;
}

export function fmtTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export function fmtDateTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function fmtDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/** Время ожидания заказа. Порог подсветки — только оформление (10 минут). */
export function waitInfo(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  const minutes = Math.max(0, Math.floor(ms / 60000));
  const label = minutes < 60 ? `${minutes} мин` : `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
  return { label, late: minutes >= 10 };
}

/* ---------- Статусы (ТЗ §7) ---------- */

export const ORDER_STATUSES = {
  new: { label: 'Новый', cls: 'status-new' },
  in_progress: { label: 'В работе', cls: 'status-in_progress' },
  awaiting_assembly: { label: 'Ожидает сборки', cls: 'status-awaiting_assembly' },
  ready_for_pickup: { label: 'Готов к выдаче', cls: 'status-ready_for_pickup' },
  issued: { label: 'Выдан', cls: 'status-issued' },
  cancelled: { label: 'Отменён', cls: 'status-cancelled' },
};

export const ITEM_STATUSES = {
  pending: { label: 'Ожидает приготовления', cls: 'status-pending' },
  in_progress: { label: 'В работе', cls: 'status-in_progress' },
  ready: { label: 'Готова', cls: 'status-ready' },
  cancelled: { label: 'Отменена', cls: 'status-cancelled' },
};

export function orderStatusBadge(status) {
  const s = ORDER_STATUSES[status] || { label: status, cls: '' };
  return h('span', { class: `status ${s.cls}`, text: s.label });
}

export function itemStatusBadge(status) {
  const s = ITEM_STATUSES[status] || { label: status, cls: '' };
  return h('span', { class: `status ${s.cls}`, text: s.label });
}

export const ROLE_LABELS = {
  admin: 'Администратор',
  waiter: 'Официант',
  barista: 'Бариста',
};

/* ---------- Тосты ---------- */

export function toast(message, type = 'info', timeoutMs = 3500) {
  const root = document.getElementById('toast-root');
  const node = h('div', { class: `toast ${type === 'error' ? 'error' : type === 'success' ? 'success' : ''}`, text: message });
  root.appendChild(node);
  setTimeout(() => {
    node.remove();
  }, timeoutMs);
}

/* ---------- Модальные окна ---------- */

/**
 * Модальное окно с подтверждением.
 * opts: { title, message, confirmLabel, danger,
 *         fields: [{name, label, type, required, placeholder, value, options}] }
 * Типы полей: text, textarea, select (options: [{value, label}]), checkbox.
 * Возвращает Promise<null | {name: value, ...}> (null — отмена;
 * для checkbox значение — boolean).
 */
export function modal(opts) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    clear(root);
    root.classList.remove('hidden');

    const inputs = {};
    const fieldNodes = (opts.fields || []).map((field) => {
      let input;
      if (field.type === 'textarea') {
        input = h('textarea', { placeholder: field.placeholder || '', rows: '3' });
      } else if (field.type === 'select') {
        input = h(
          'select',
          {},
          ...(field.options || []).map((opt) =>
            h('option', { value: String(opt.value), text: opt.label })
          )
        );
        if (field.value !== undefined && field.value !== null) {
          input.value = String(field.value);
        }
      } else if (field.type === 'checkbox') {
        input = h('input', { type: 'checkbox' });
        input.checked = Boolean(field.value);
      } else {
        input = h('input', {
          type: field.type || 'text',
          placeholder: field.placeholder || '',
          value: field.value || '',
        });
      }
      inputs[field.name] = input;
      if (field.type === 'checkbox') {
        return h(
          'div',
          { class: 'field field-checkbox' },
          input,
          h('label', { text: field.label })
        );
      }
      return h(
        'div',
        { class: 'field' },
        h('label', { text: field.label + (field.required ? ' *' : '') }),
        input
      );
    });

    const errorNode = h('div', { class: 'field-error hidden' });

    function close(value) {
      root.classList.add('hidden');
      clear(root);
      document.removeEventListener('keydown', onKey);
      resolve(value);
    }

    function onKey(e) {
      if (e.key === 'Escape') close(null);
    }

    function submit() {
      const result = {};
      for (const [name, input] of Object.entries(inputs)) {
        const field = (opts.fields || []).find((f) => f.name === name);
        if (field && field.type === 'checkbox') {
          result[name] = input.checked;
          continue;
        }
        const value = input.value.trim();
        if (field && field.required && !value) {
          errorNode.textContent = `Заполните поле «${field.label}»`;
          errorNode.classList.remove('hidden');
          input.focus();
          return;
        }
        result[name] = value;
      }
      close(result);
    }

    const form = h(
      'form',
      {
        class: 'modal',
        onSubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      h('h3', { class: 'modal-title', text: opts.title || 'Подтверждение' }),
      opts.message ? h('p', { text: opts.message }) : null,
      fieldNodes,
      errorNode,
      h(
        'div',
        { class: 'modal-actions' },
        opts.onlyConfirm
          ? null
          : h('button', {
              type: 'button',
              class: 'btn',
              text: 'Отмена',
              onClick: () => close(null),
            }),
        h('button', {
          type: 'submit',
          class: `btn ${opts.danger ? 'btn-danger' : 'btn-primary'}`,
          text: opts.confirmLabel || 'Подтвердить',
        })
      )
    );

    root.appendChild(form);
    root.addEventListener('click', (e) => {
      if (e.target === root) close(null);
    });
    document.addEventListener('keydown', onKey);
    const firstInput = form.querySelector('input, textarea, select');
    if (firstInput) firstInput.focus();
  });
}

export function navigate(hash) {
  if (location.hash === hash) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    location.hash = hash;
  }
}
