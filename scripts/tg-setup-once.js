// Разовая настройка бота @aromatika_crm_bot: описание профиля.
// Токен читается из .env, в код и репозиторий не попадает.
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
  if (!data.ok) throw new Error(`${method}: ${JSON.stringify(data)}`);
  return data;
}

async function main() {
  const token = readToken();
  const a = await call(token, 'setMyDescription', {
    description:
      'Рабочее место кофейни «АРОМАТИКА»: заказы, очередь, оплата, финансы. Вход — логин и пароль из системы.',
  });
  const b = await call(token, 'setMyShortDescription', {
    short_description: 'CRM кофейни: заказы, очередь, финансы',
  });
  const me = await call(token, 'getMe', {});
  console.log('bot:', '@' + me.result.username, '| description:', a.ok, '| short:', b.ok);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
