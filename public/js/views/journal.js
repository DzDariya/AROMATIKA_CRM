/**
 * Журнал действий (ТЗ §8.2) — только администратор.
 */

import { api } from '../api.js';
import { h, clear, toast, fmtDateTime } from '../ui.js';
import { formatHistoryEntry } from './labels.js';

let limit = 100;

export async function render(container) {
  container.appendChild(h('h1', { class: 'page-title', text: 'Журнал действий' }));
  const root = h('div', {});
  container.appendChild(root);
  await draw(root);
}

async function draw(root) {
  clear(root);

  const toolbar = h('div', { class: 'queue-toolbar' });
  for (const value of [50, 100, 200, 500]) {
    toolbar.appendChild(
      h('button', {
        class: `chip ${limit === value ? 'active' : ''}`,
        text: `Последние ${value}`,
        onClick: () => {
          limit = value;
          draw(root).catch((err) => toast(err.message, 'error'));
        },
      })
    );
  }
  toolbar.appendChild(
    h('button', {
      class: 'chip',
      text: '⟳ Обновить',
      onClick: () => draw(root).catch((err) => toast(err.message, 'error')),
    })
  );
  root.appendChild(toolbar);

  let entries;
  try {
    const data = await api.get(`/api/audit?limit=${limit}`);
    entries = data.entries;
  } catch (err) {
    root.appendChild(h('div', { class: 'empty-state', text: err.message }));
    return;
  }

  if (entries.length === 0) {
    root.appendChild(h('div', { class: 'empty-state', text: 'Событий пока нет' }));
    return;
  }

  const table = h('table', { class: 'data' });
  table.appendChild(
    h(
      'thead',
      {},
      h('tr', {},
        h('th', { text: 'Дата и время' }),
        h('th', { text: 'Сотрудник' }),
        h('th', { text: 'Событие' }))
    )
  );
  const tbody = h('tbody', {});
  for (const entry of entries) {
    tbody.appendChild(
      h(
        'tr',
        {},
        h('td', { style: 'white-space:nowrap', text: fmtDateTime(entry.createdAt) }),
        h('td', { text: entry.userName || 'Система' }),
        h('td', { text: formatHistoryEntry(entry) })
      )
    );
  }
  table.appendChild(tbody);
  root.appendChild(h('div', { class: 'table-wrap' }, table));
}

export async function refresh(container) {
  const scroll = window.scrollY;
  clear(container);
  await render(container);
  window.scrollTo(0, scroll);
}
