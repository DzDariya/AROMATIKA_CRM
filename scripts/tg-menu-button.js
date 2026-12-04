// Настройка кнопки меню бота: открывает CRM как Telegram Mini App.
// Запуск: node scripts/tg-menu-button.js https://<адрес-crm>
'use strict';

const fs = require('node:fs');
const path = require('node:path');

function readToken() {
  const env = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8');
  const m = env.match(/^TELEGRAM_BOT_TOKEN=(.+)$/m);
  if (!m) throw new Error('TELEGRAM_BOT_TOKEN не найден в .env');
  return m[1].trim();
}

async function call(token, method, params) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`${method}: ${JSON.stringify(data.result ?? data)}`);
  return data;
}

async function main() {
  const url = process.argv[2];
  if (!url) throw new Error('Укажите адрес CRM: node scripts/tg-menu-button.js https://...');
  const token = readToken();

  await call(token, 'setChatMenuButton', {
    menu_button: { type: 'web_app', text: 'Открыть CRM', web_app: { url } },
  });

  const cur = await call(token, 'getChatMenuButton', {});
  console.log('Кнопка меню:', JSON.stringify(cur.result));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
