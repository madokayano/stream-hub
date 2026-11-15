# Как добавить платформу или сервис донатов

Архитектура специально сделана так, чтобы расширение было одним файлом.

## Новая платформа чата

1. Создайте `src/adapters/мояплатформа.js` — пример берите с `src/adapters/vkplay.js` (самый короткий).
2. Минимальный контракт класса:

```js
class MyAdapter {
  constructor(bus, state, logger) { /* ... */ }
  start() { /* подключиться; на каждое сообщение: */ }
  stop()  { /* отключиться */ }
  sendMessage(text) { return false; } // true, если умеете писать в чат
}
```

3. На каждое сообщение эмитьте событие в шину:

```js
this.bus.emitEvent('chat', {
  platform: 'myplatform',
  id, user, userColor, avatar, text,
  badges: [], isMod, isOwner, ts: Date.now(),
});
```

4. Подключите адаптер в `src/server.js`: создайте инстанс рядом с остальными,
   вызовите `start()` в `live()` и `stop()` в `stop()`, добавьте в `adapters: { ... }` ответа `/api/state`.
5. В `public/js/panel.js` добавьте платформу в `PLATFORM_LABEL` и в список фильтров.
6. В `public/overlay/overlay.css` — цвет бейджа `.pf-myplatform`.

## Новый сервис донатов

Всё сводится к одному вызову — `ingest()`, он сам считает статистику и шлёт события в панель и оверлеи:

```js
this.ingest({
  source: 'myservice',
  user: 'Ник',
  amount: 300,
  currency: 'RUB',
  message: 'текст зрителя',
  ts: Date.now(),
});
```

Дальше всё бесплатно работает: алерты, «донат → трек», «донат → клип».
Пример realtime-подключения смотрите в `startDonateX()` (`src/donations.js`),
пример опроса — в `startDonatePay()`.

## Новый источник треков

`src/resolver.js` → метод `resolve()`. Возвращайте объект:

```js
{ ok: true, kind: 'youtube', url, title, artist, duration, thumb,
  streamUrl,   // прямой аудиопоток — лучший вариант
  embedUrl,    // iframe-плеер, если потока нет
  source: 'mysource' }
```

## Перед пушем

```bash
for f in main.js standalone.js src/*.js src/adapters/*.js public/js/*.js; do node --check "$f"; done
npm run demo      # проверить руками
```
CI (`ci.yml`) делает это же автоматически.
