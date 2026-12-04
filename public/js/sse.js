/**
 * SSE-подключение к серверу.
 * При потере связи — статус в UI, автоматическое переподключение
 * браузером и полная синхронизация данных после восстановления.
 */

let source = null;
let hadError = false;

export function startSse({ onEvent, onStatus }) {
  stopSse();
  source = new EventSource('/api/events');

  source.onopen = () => {
    const recovered = hadError;
    hadError = false;
    onStatus(true);
    if (recovered) onEvent({ type: 'resync' });
  };

  source.onerror = () => {
    hadError = true;
    onStatus(false);
  };

  source.onmessage = (e) => {
    try {
      onEvent(JSON.parse(e.data));
    } catch {
      /* некорректный кадр — игнорируем, приоритет у переподключения */
    }
  };
}

export function stopSse() {
  if (source) {
    source.close();
    source = null;
  }
}
