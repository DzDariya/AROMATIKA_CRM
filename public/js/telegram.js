/**
 * Интеграция с Telegram Mini App (CRM внутри клиента Telegram).
 *
 * Работает только в WebView Telegram: скрипт Telegram подгружается
 * динамически, поэтому на обычных рабочих местах в локальной сети
 * (даже без интернета) ничего внешнего не запрашивается.
 *
 * Что даёт:
 *  - корректную высоту экрана: Telegram меняет viewport при открытии
 *    клавиатуры и прокрутке, поэтому высота живёт в переменной
 *    `--app-height` вместо статичного `100vh`;
 *  - полноэкранное открытие (`expand`);
 *  - цвет шапки/фона Telegram в фирменной гамме;
 *  - подтверждение закрытия (защита от случайного свайпа вниз);
 *  - вертикальные свайпы не закрывают приложение при прокрутке.
 */

const TG_SCRIPT = 'https://telegram.org/js/telegram-web-app.js';

/** Определение WebView Telegram: юзер-агент или параметры запуска Mini App. */
function isTelegram() {
  const hint = `${navigator.userAgent} ${window.location.search}`;
  return /Telegram|t\.me|tgWebApp/i.test(hint);
}

function loadScript(src) {
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

/** Синхронизация высоты экрана (--app-height) для корректной прокрутки. */
function applyViewport(tg) {
  const height =
    tg && typeof tg.viewportStableHeight === 'number' && tg.viewportStableHeight > 0
      ? tg.viewportStableHeight
      : window.innerHeight;
  document.documentElement.style.setProperty('--app-height', `${Math.round(height)}px`);
}

/**
 * Инициализация. Возвращает объект Telegram.WebApp или null,
 * если открыто вне Telegram (все вызовы безопасны на обычном рабочем месте).
 */
export async function initTelegram() {
  // Высота нужна сразу — до загрузки любого скрипта.
  applyViewport(null);

  if (!isTelegram()) {
    window.addEventListener('resize', () => applyViewport(null));
    return null;
  }

  const loaded = await loadScript(TG_SCRIPT);
  const tg = loaded && window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  if (!tg) {
    window.addEventListener('resize', () => applyViewport(null));
    return null;
  }

  try {
    tg.ready(); // Telegram видит, что контент отрисован
    if (typeof tg.expand === 'function') tg.expand(); // открыть на весь экран
    // Фирменная гамма: шапка и фон Telegram — тёплый бежевый, как в CRM.
    if (typeof tg.setHeaderColor === 'function') tg.setHeaderColor('#f7f4ef');
    if (typeof tg.setBackgroundColor === 'function') tg.setBackgroundColor('#f7f4ef');
    // Свайп вниз при прокрутке не должен закрывать рабочее место.
    if (typeof tg.disableVerticalSwipes === 'function') tg.disableVerticalSwipes();
    // Перед закрытием — подтверждение (не потерять незавершённый заказ).
    if (typeof tg.enableClosingConfirmation === 'function') tg.enableClosingConfirmation();
  } catch {
    /* отдельные версии Telegram могут не поддерживать часть методов */
  }

  document.documentElement.classList.add('tg-mini-app');

  applyViewport(tg);
  window.addEventListener('resize', () => applyViewport(tg));
  if (typeof tg.onEvent === 'function') {
    tg.onEvent('viewportChanged', () => applyViewport(tg));
  }
  return tg;
}
