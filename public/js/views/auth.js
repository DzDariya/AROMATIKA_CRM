/**
 * Экраны входа и первоначальной настройки (создание первого администратора).
 */

import { api, ApiError } from '../api.js';
import { h, clear, toast } from '../ui.js';

export function renderLogin(container, { onSuccess, onNeedSetup }) {
  const errorNode = h('div', { class: 'field-error mb-8 hidden' });
  const loginInput = h('input', { type: 'text', autocomplete: 'username', required: true });
  const passwordInput = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const submitBtn = h('button', { type: 'submit', class: 'btn btn-primary btn-block', text: 'Войти' });

  const form = h(
    'form',
    {
      onSubmit: async (e) => {
        e.preventDefault();
        errorNode.classList.add('hidden');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Вход…';
        try {
          const data = await api.post('/api/login', {
            login: loginInput.value.trim(),
            password: passwordInput.value,
          });
          clear(container);
          onSuccess(data);
        } catch (err) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Войти';
          errorNode.textContent = err instanceof ApiError ? err.message : 'Ошибка входа';
          errorNode.classList.remove('hidden');
          passwordInput.value = '';
          passwordInput.focus();
        }
      },
    },
    h('div', { class: 'auth-brand' },
      h('span', { class: 'auth-mark', 'aria-hidden': 'true' }),
      h('span', { class: 'brand-name', text: 'АРОМАТИКА' }),
      h('span', { class: 'brand-sub', text: 'CRM кофейни' })
    ),
    errorNode,
    h('div', { class: 'field' }, h('label', { text: 'Логин' }), loginInput),
    h('div', { class: 'field' }, h('label', { text: 'Пароль' }), passwordInput),
    submitBtn,
    h('p', { class: 'field-hint mt-12', text: 'Рабочее место подключается к серверу по адресу этой страницы.' })
  );

  clear(container).appendChild(
    h('div', { class: 'auth-screen' }, h('div', { class: 'auth-card' }, form))
  );
  loginInput.focus();

  // Если система ещё не настроена — предложить настройку.
  api
    .get('/api/setup/status')
    .then((s) => {
      if (s.needsSetup) {
        form.appendChild(
          h('button', {
            type: 'button',
            class: 'btn btn-block mt-12',
            text: 'Первоначальная настройка',
            onClick: () => {
              clear(container);
              onNeedSetup();
            },
          })
        );
      }
    })
    .catch(() => {});

  // Публичное демо: подсказка с гостевыми доступами под формой входа.
  // В рабочей кофейне эндпоинт отвечает { enabled: false } и ничего не показывает.
  api
    .get('/api/demo')
    .then((d) => {
      if (!d || !d.enabled) return;
      const hint = h(
        'div',
        { class: 'demo-hint' },
        h('div', { class: 'demo-hint-title', text: 'Демо-режим' }),
        h(
          'p',
          { class: 'demo-hint-creds' },
          `Логин: ${d.login} · Пароль: ${d.password}`
        ),
        h('p', { class: 'field-hint', text: d.hint || '' }),
        h('button', {
          type: 'button',
          class: 'btn btn-block mt-12',
          text: 'Войти как гость',
          onClick: () => {
            loginInput.value = d.login;
            passwordInput.value = d.password;
            form.requestSubmit();
          },
        })
      );
      form.insertBefore(hint, form.lastChild);
    })
    .catch(() => {});
}

export function renderSetup(container, { onSuccess, onDone }) {
  const errorNode = h('div', { class: 'field-error mb-8 hidden' });
  const loginInput = h('input', { type: 'text', autocomplete: 'username', required: true, placeholder: 'admin' });
  const nameInput = h('input', { type: 'text', autocomplete: 'name', required: true, placeholder: 'Администратор' });
  const passwordInput = h('input', { type: 'password', autocomplete: 'new-password', required: true });
  const repeatInput = h('input', { type: 'password', autocomplete: 'new-password', required: true });
  const submitBtn = h('button', { type: 'submit', class: 'btn btn-primary btn-block', text: 'Создать и войти' });

  const form = h(
    'form',
    {
      onSubmit: async (e) => {
        e.preventDefault();
        errorNode.classList.add('hidden');
        const login = loginInput.value.trim();
        const displayName = nameInput.value.trim();
        const password = passwordInput.value;
        if (password.length < 8) {
          errorNode.textContent = 'Пароль должен содержать не менее 8 символов';
          errorNode.classList.remove('hidden');
          return;
        }
        if (password !== repeatInput.value) {
          errorNode.textContent = 'Пароли не совпадают';
          errorNode.classList.remove('hidden');
          return;
        }
        submitBtn.disabled = true;
        submitBtn.textContent = 'Создание…';
        try {
          await api.post('/api/setup', { login, displayName, password });
          toast('Администратор создан', 'success');
          onSuccess({ login, password });
        } catch (err) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Создать и войти';
          errorNode.textContent = err instanceof ApiError ? err.message : 'Ошибка настройки';
          errorNode.classList.remove('hidden');
        }
      },
    },
    h('div', { class: 'auth-brand' },
      h('span', { class: 'auth-mark', 'aria-hidden': 'true' }),
      h('span', { class: 'brand-name', text: 'АРОМАТИКА' }),
      h('span', { class: 'brand-sub', text: 'Первоначальная настройка CRM' })
    ),
    h('p', { class: 'field-hint', text: 'Создайте учётную запись первого администратора. Пароль запишите в надёжное место.' }),
    errorNode,
    h('div', { class: 'field' }, h('label', { text: 'Логин' }), loginInput),
    h('div', { class: 'field' }, h('label', { text: 'Имя сотрудника' }), nameInput),
    h('div', { class: 'field' },
      h('label', { text: 'Пароль (от 8 символов)' }), passwordInput),
    h('div', { class: 'field' }, h('label', { text: 'Повторите пароль' }), repeatInput),
    submitBtn
  );

  clear(container).appendChild(
    h('div', { class: 'auth-screen' }, h('div', { class: 'auth-card' }, form))
  );
  loginInput.focus();
}
