/**
 * Управление сотрудниками: только администратор.
 * Пароли передаются только на сервер и не отображаются.
 */

import { api } from '../api.js';
import { invalidate } from '../store.js';
import { h, clear, toast, modal, fmtDateTime, ROLE_LABELS } from '../ui.js';

async function loadUsers() {
  const data = await api.get('/api/staff/manage');
  return data.users;
}

async function userModal(existing) {
  const fields = [
    { name: 'displayName', label: 'Имя сотрудника', required: true, value: existing ? existing.displayName : '' },
  ];
  if (!existing) {
    fields.unshift({ name: 'login', label: 'Логин (латиница)', required: true });
  }
  fields.push({
    name: 'role',
    label: 'Роль',
    type: 'select',
    value: existing ? existing.role : 'barista',
    options: [
      { value: 'admin', label: ROLE_LABELS.admin || 'Администратор' },
      { value: 'waiter', label: ROLE_LABELS.waiter || 'Официант' },
      { value: 'barista', label: ROLE_LABELS.barista || 'Бариста' },
    ],
  });
  fields.push({
    name: 'password',
    label: existing ? 'Новый пароль (оставьте пустым, чтобы не менять)' : 'Пароль (от 8 символов)',
    required: !existing,
    type: 'password',
  });

  const result = await modal({
    title: existing ? `Изменить: ${existing.displayName}` : 'Новый сотрудник',
    confirmLabel: existing ? 'Сохранить' : 'Создать',
    fields,
  });
  if (!result) return null;
  if (!existing && (!result.password || result.password.length < 8)) {
    toast('Пароль должен содержать не менее 8 символов', 'error');
    return null;
  }
  if (existing && result.password && result.password.length < 8) {
    toast('Пароль должен содержать не менее 8 символов', 'error');
    return null;
  }

  const payload = {
    displayName: result.displayName,
    role: result.role,
  };
  if (!existing) payload.login = result.login;
  if (result.password) payload.password = result.password;
  return payload;
}

export async function render(container) {
  container.appendChild(h('h1', { class: 'page-title', text: 'Сотрудники' }));
  const root = h('div', {});
  container.appendChild(root);

  async function redraw() {
    const users = await loadUsers();
    clear(root);

    root.appendChild(
      h(
        'div',
        { class: 'row mb-8' },
        h('button', {
          class: 'btn btn-primary',
          text: '+ Новый сотрудник',
          onClick: async () => {
            const payload = await userModal(null);
            if (!payload) return;
            try {
              await api.post('/api/staff', payload);
              toast('Сотрудник создан', 'success');
              invalidate('staff');
              await redraw();
            } catch (err) {
              toast(err.message, 'error');
            }
          },
        })
      )
    );

    const table = h('table', { class: 'data' });
    table.appendChild(
      h(
        'thead',
        {},
        h('tr', {},
          h('th', { text: 'Имя' }),
          h('th', { text: 'Логин' }),
          h('th', { text: 'Роль' }),
          h('th', { text: 'Статус' }),
          h('th', { text: 'Создан' }),
          h('th', { text: 'Действия' }))
      )
    );
    const tbody = h('tbody', {});

    for (const user of users) {
      tbody.appendChild(
        h(
          'tr',
          {},
          h('td', { class: 'bold', text: user.displayName }),
          h('td', { text: user.login }),
          h('td', { text: ROLE_LABELS[user.role] || user.role }),
          h('td', {}, h('span', {
            class: `status ${user.active ? 'status-ready_for_pickup' : 'status-cancelled'}`,
            text: user.active ? 'Активен' : 'Отключён',
          })),
          h('td', { text: fmtDateTime(user.createdAt) }),
          h(
            'td',
            {},
            h(
              'div',
              { class: 'row' },
              h('button', {
                class: 'btn btn-small',
                text: 'Изменить',
                onClick: async () => {
                  const payload = await userModal(user);
                  if (!payload) return;
                  try {
                    await api.patch(`/api/staff/${user.id}`, payload);
                    toast('Данные обновлены', 'success');
                    invalidate('staff');
                    await redraw();
                  } catch (err) {
                    toast(err.message, 'error');
                  }
                },
              }),
              h('button', {
                class: 'btn btn-small',
                text: user.active ? 'Отключить' : 'Включить',
                onClick: async () => {
                  try {
                    await api.patch(`/api/staff/${user.id}`, { active: !user.active });
                    toast(user.active ? 'Сотрудник отключён' : 'Сотрудник включён', 'success');
                    invalidate('staff');
                    await redraw();
                  } catch (err) {
                    toast(err.message, 'error');
                  }
                },
              })
            )
          )
        )
      );
    }
    table.appendChild(tbody);
    root.appendChild(h('div', { class: 'table-wrap' }, table));

    root.appendChild(
      h('p', {
        class: 'field-hint mt-12',
        text: 'Отключённый сотрудник не сможет войти. Нельзя отключить последнего администратора и собственную запись.',
      })
    );
  }

  await redraw();
}

export async function refresh(container) {
  const scroll = window.scrollY;
  clear(container);
  await render(container);
  window.scrollTo(0, scroll);
}
