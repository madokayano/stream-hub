# Stream Hub

[![build](https://github.com/madokayano/stream-hub/actions/workflows/main.yml/badge.svg)](https://github.com/madokayano/stream-hub/actions/workflows/main.yml)
[![ci](https://github.com/madokayano/stream-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/madokayano/stream-hub/actions/workflows/ci.yml)
[![release](https://img.shields.io/github/v/release/madokayano/stream-hub)](https://github.com/madokayano/stream-hub/releases)
[![license](https://img.shields.io/github/license/madokayano/stream-hub)](LICENSE)

Мультичат, донаты, треки и видеоклипы для стримера — панель управления и OBS-оверлеи.

**Текущая версия: см. `package.json`. Что менялось — `CHANGELOG.md`.**

## ⬇️ Готовые сборки

В разделе **[Releases](https://github.com/madokayano/stream-hub/releases)** (последняя версия — всегда сверху):

| Файл | Что это |
|---|---|
| **StreamHub-Setup-<версия>.exe** (~81 МБ) | установщик для Windows 10/11 x64 — обычная установка, ярлыки на рабочем столе и в меню «Пуск», удаление через «Программы и компоненты» |
| **StreamHub-<версия>-portable.exe** (~75 МБ) | портативная версия: один файл, без установки. Данные (`data/`) создаются рядом с .exe — можно носить на флешке |

Собираются автоматически в GitHub Actions при пуше тега `v*` — вручную ничего запускать не нужно.
Локальная сборка (`npm run dist`) по-прежнему складывает файлы в `release/`, но эта папка в git не попадает.

**Чем портативная отличается:** не ставится в систему, не создаёт ярлыков и записей в реестре.
Первый запуск распаковывает приложение в `%TEMP%\StreamHub` (это нормально), а конфиг, баллы и клипы
пишутся в папку `data` рядом с `.exe` — то есть их можно взять с собой или сделать резервную копию
одним копированием папки. Кнопка «Открыть папку с данными» в меню «Сервис» ведёт именно туда.

Запуск портативной: двойной клик по `StreamHub-<версия>-portable.exe`. Всё.
(Первый старт на новом ПК может занять 5–10 секунд — распаковка.)

Обе сборки **без цифровой подписи** (сертификат не покупался), поэтому SmartScreen может показать
«Неизвестный издатель» → «Подробнее» → «Выполнить в любом случае». Данные (конфиг, баллы, клипы) хранятся
в `%APPDATA%\stream-hub\data` и при удалении приложения не пропадают.

После установки приложение запускает локальное ядро и открывает панель — она же доступна в браузере
по `http://localhost:4555/`. Пересобрать установщик после правок: `npm run dist`.

---

Готовое приложение (Electron + локальный сервер): одна панель управления, OBS-оверлеи и автоматизация
«донат/баллы → трек или клип в эфире».

```
stream-hub/
├─ main.js               Electron-обёртка (запускает ядро, открывает панель)
├─ standalone.js         запуск ядра без Electron (панель в браузере)
├─ src/
│  ├─ server.js          HTTP API + WebSocket + OAuth Twitch
│  ├─ bus.js             шина событий и WS-хаб (панель + оверлеи)
│  ├─ state.js           конфиг, баллы, клипы, история (JSON в data/)
│  ├─ adapters/          twitch / youtube / kick / vkplay
│  ├─ donations.js       DonationAlerts, DonatePay, DonateX (SignalR), вебхук, демо
│  ├─ resolver.js        ссылка → трек (YouTube, SoundCloud, файлы, yt-dlp)
│  ├─ tracks.js          очередь треков и состояние плеера
│  ├─ clips.js           парсинг клипов и создание клипов в Twitch
│  └─ commands.js        !sr, !clip, !баллы, !queue, донат → заказ
├─ public/
│  ├─ index.html         панель управления
│  ├─ overlays.html      страница со всеми OBS-ссылками
│  └─ overlay/           chat, donations, clips, nowplaying, player
├─ music/                пример локальной папки с музыкой
├─ data/                 config.json, points.json, clips.json (создаётся само)
└─ demo.html             скриншоты/предпросмотр (открывается в песочнице)
```

---

## 1. Запуск

```bash
cd stream-hub
npm install          # один раз
npm start            # Electron-приложение (панель в отдельном окне)
```

Варианты:

| Команда | Что делает |
|---|---|
| `npm start` | десктоп-приложение, данные в `%APPDATA%/stream-hub/data` |
| `npm run server` | только ядро, панель в браузере: http://localhost:4555 |
| `npm run demo` | ядро + демо-донаты и демо-чат (для проверки) |

Порт меняется в `data/config.json` (`"port": 4555`) или в настройках панели.

**Оставьте скрытое окно открытым** — оно и есть сервер. Панель можно открыть и в обычном браузере
по `http://localhost:4555/`, тогда Electron можно свернуть.

---

## 2. Подключение платформ

Все токены вводятся на вкладке **Настройки** (сохраняются в `data/config.json`), после — кнопка
**«Сохранить и перезапустить»**.

### Twitch
- `Канал` — логин без `#`.
- Чтобы **писать в чат и создавать клипы**, нужен OAuth:
  1. создайте приложение на https://dev.twitch.tv/console (OAuth redirect: `http://localhost:4555/api/twitch/callback`);
  2. впишите Client-Id и Client Secret в настройках;
  3. нажмите «Получить ссылку OAuth» → авторизуйтесь — токен сохранится сам.
- Без токена чат читается анонимно (tmi.js justinfan), команды работают, ответы бота — только в панели.

### YouTube
- Нужен **ID текущей трансляции** (`watch?v=XXXXXXXXXXX` или `youtube.com/live/XXXXXXXXXXX`).
- Super Chat приходит как донат-событие.
- Для чтения чата и треков нужен вход по кнопке «Войти» — cookies передаются в yt-dlp,
  это обходит «Подтвердите, что вы не робот».

### Яндекс.Музыка
- Вход по кнопке «Войти» (Настройки → Вход в аккаунты). Нужен для прямого чтения треков.
- Без входа трек из Яндекс.Музыки находится на YouTube по названию.

### Kick
- Только `slug` канала (например `xqc`). Работает без токенов через публичный Pusher-протокол чата.
- Если Kick меняет протокол — смотрите `src/adapters/kick.js`, там один метод `subscribe()`.

### VK Play Live
Публичного chat-API у платформы нет, поэтому два пути:
1. **Мост**: `wsUrl` — ваш скрейпер/расширение присылает JSON `{user, text, color, badges}`.
2. **HTTP**: `POST /api/vkplay/chat` с тем же JSON — удобно для своего бота.

---

## 3. Донаты

| Источник | Что нужно |
|---|---|
| DonationAlerts | `token` (Настройки → Донаты), включить |
| **DonateX** | `token` из кабинета (Настройки → API и доступ), включается realtime-хаб — опрос не нужен |
| DonatePay | `token`, опрос каждые N секунд |
| Twitch Bits / Sub | работает при подключённом Twitch-чате |
| YouTube Super Chat | работает при подключённом YouTube-чате |
| Любой сервис | `POST /api/webhook/donation` (StreamElements, Streamlabs, свой бот) |

Пример вебхука:

```bash
curl -X POST http://localhost:4555/api/webhook/donation \
  -H "Content-Type: application/json" \
  -d '{"source":"streamelements","user":"Mira","amount":300,"message":"Закажи https://youtu.be/..."}'
```

Поддерживаются форматы StreamElements/Streamlabs (`data.donation`), а также `secret` (`x-webhook-secret`),
если задан `webhookSecret`.

### DonateX (нативно, realtime)

DonateX встроен напрямую — через публичный SignalR-хаб `https://donatex.gg/api/public-donations-hub`.

1. Кабинет DonateX → **Настройки → API и доступ** → скопируйте **external token** (работает без OAuth-приложений;
   если делаете интеграцию для других стримеров — OAuth-токен со scope `donations.subscribe`).
2. Панель → Настройки → Донаты → впишите токен, поставьте «DonateX включить» → «Сохранить и перезапустить».
3. Кнопка **«Проверить токен DonateX»** дергает `GET /v1/user/me`, кнопка **«Тестовый донат DonateX»** —
   `POST /v1/test-donation` (донат проходит весь путь: алерт в виджете, realtime-событие, вебхуки).

Что поддерживается из объекта доната DonateX:

| Поле DonateX | Куда попадает |
|---|---|
| `amountInRub` / `amount` | сумма доната (в статистике и алерте) |
| `message` | текст сообщения → парсинг ссылок на трек/клип |
| `musicLink` | **сразу трек в очередь** (заказ музыки средствами DonateX) |
| `voiceMessagePath` / `videoMessagePath` | помечается как голосовое/видео-сообщение в ленте |
| `isTest` | тестовый донат (можно фильтровать) |
| `DonationRerun` | повтор/одобрение после модерации — дедуплицируется по `id` |
| `GoalUpdated` | событие цели сбора (уходит в WS как `goal`) |

Вебхуки DonateX тоже возможны, но им нужен **HTTPS-адрес**, поэтому для локального приложения
используется realtime-хаб; если у вас есть публичный домен — можно повесить вебхук на
`/api/webhook/donation` (секрет в `X-DonateX-Signature` считается как HMAC-SHA256 от сырого тела).

Проверка без реальных денег — кнопка **«Тестовый донат»** или:

```bash
curl -X POST http://localhost:4555/api/donation/test -H "Content-Type: application/json" \
  -d '{"amount":200,"user":"Тестер","message":"трек https://youtu.be/dQw4w9WgXcQ"}'
```

---

## 4. Треки

Заказ трека — любым из способов:

| Как | Что происходит |
|---|---|
| Панель → Треки → «В очередь» | трек сразу в очередь |
| `!sr <ссылка или название>` в чате | списывает баллы, добавляет в очередь |
| Донат ≥ цены трека с текстом/ссылкой | трек из ссылки или по названию |
| Донат со ссылкой на клип | клип в эфир (а не трек) |

Поддерживаемые источники:
- **YouTube** (watch / youtu.be / shorts / music) — ссылка и поиск по названию;
- **SoundCloud** — ссылка;
- **прямые файлы** `.mp3 .ogg .m4a .aac .wav .flac .opus .mp4 .webm` (в т.ч. по `http://`);
- **локальная папка** — укажите `tracks.localFolder` (например `C:\Music`), заказ по имени файла;
  раздаётся браузеру через `/media/...`;
- **всё остальное** (Bandcamp, VK, Rutube, Boosty, Vimeo…) — через `yt-dlp`.

### yt-dlp (рекомендуется)
Без него YouTube/SoundCloud играют через встроенный iframe-плеер (работает, но без точного
конца трека и без «прочих» источников). С ним сервер получает прямой аудиопоток:

```bash
# Windows
winget install yt-dlp
# или: pip install -U yt-dlp
```
Проверка: панель → Треки → индикатор `yt-dlp: найден`. Если бинарник не в PATH — путь в
`tracks.ytdlpPath` (например `C:\tools\yt-dlp.exe`).

Лимиты: `tracks.maxQueue`, `tracks.maxDurationSec`, включатели по источникам — в настройках.

---

## 5. Клипы

1. **Из доната**: зритель пишет в сообщении ссылку `https://clips.twitch.tv/...`, `kick.com/.../clips/clip_...`
   или `youtube.com/clip/...` → клип встаёт первым и (по умолчанию) перебивает текущий трек.
2. **Из чата**: модератор кидает ссылку клипа → он уходит в эфир (команда `!clip` создаёт клип через Twitch API).
3. **`!clip`** от зрителя — создаёт клип (нужен OAuth Twitch, кулдаун `clips.cooldownSec`, цена `points.clipPrice`).
4. **Вручную** — панель → Клипы → ссылка → «В эфир» / кнопка «Сделать клип».

Отключить перебивание: `"clips": { "interrupt": false }`.

---

## 6. Баллы и команды

По умолчанию: +1 балл за сообщение (кулдаун 60 с), трек — 100, клип — 150.

| Команда | Действие |
|---|---|
| `!sr <ссылка/название>` | заказать трек |
| `!clip` | создать клип |
| `!баллы` | свой баланс |
| `!топ` | топ-5 зрителей |
| `!queue` | что играет и что дальше |
| `!skip` | пропустить трек (только модератор) |

Имена команд и цены меняются в настройках (`points.*`).

---

## 7. OBS

Откройте в панели кнопку **«OBS-оверлеи»** (или `http://localhost:4555/overlays.html`) — там все ссылки
с кнопкой «копировать».

| Оверлей | Размер | Что делает |
|---|---|---|
| `/overlay/chat.html` | 400×800 | мультичат для зрителей |
| `/overlay/donations.html` | 800×400 | донат-алерт + звук |
| `/overlay/clips.html` | 960×600 | проигрывает клип из доната/команды |
| `/overlay/nowplaying.html` | 420×120 | плашка «сейчас играет» |
| `/overlay/player.html` | 320×180 | **звук**: скрытый источник, добавьте с галкой «Управление аудио через OBS» и уберите из сцены |

Важно: `player.html` — единственный источник, который реально звучит. Остальные оверлеи беззвучны
(кроме донат-алерта, у него короткий бип). Плеер и звук живут, пока открыт хотя бы один его экземпляр.

Если OBS на другом ПК — замените `localhost` на IP стрим-ПК (панель показывает LAN-адреса в `/api/state`).

---

## 8. API (если захотите свою автоматизацию)

```
GET    /api/state                     конфиг, плеер, клипы, топ баллов, URL-ы
PUT    /api/config                    частичное обновление конфига
POST   /api/restart                   перезапуск адаптеров
POST   /api/chat                      вброс сообщения в мультичат
POST   /api/webhook/donation          донат из любого сервиса
POST   /api/donation/test             тестовый донат
GET    /api/player                    очередь и текущий трек
POST   /api/tracks                    {query, user} — добавить трек
POST   /api/tracks/next|pause|seek|clear
DELETE /api/tracks/:id                удалить из очереди
POST   /api/tracks/:id/move           {dir:"up"|"down"}
GET    /api/tracks/detect             найден ли yt-dlp
GET    /api/donatex/profile           проверка токена DonateX (GET /v1/user/me)
POST   /api/donatex/test              тестовый донат через API DonateX
GET    /api/clips                     лог клипов
POST   /api/clips/play                {url} — клип в эфир
POST   /api/clips/create              создать клип в Twitch
GET    /api/points                    топ зрителей
POST   /api/points                    {platform,user,amount} начислить
WS     /ws                            все события в реальном времени
POST   /api/vkplay/chat               мост чата VK Play
```

События WS: `chat`, `donation`, `donation-total`, `player`, `track-added`, `track-started`,
`track-removed`, `clip`, `points`, `bot`, `adapter`, `error`.

---

## 9. Что проверить при первом запуске

1. `npm run demo` — убедитесь, что панель, донаты и очередь работают.
2. Настройки → впишите Twitch-канал → «Сохранить и перезапустить» → в сайдбаре Twitch станет зелёным.
3. Настройки → DonationAlerts token → «Тестовый донат» → откройте `/overlay/donations.html`.
4. Добавьте в OBS `player.html` (звук) и `nowplaying.html` (плашка) → закажите трек из панели.
5. `!sr` из чата → проверьте списание баллов.

## 10. Ограничения, о которых честно

- **VK Play Live** — официального API чата нет: работает через ваш мост/вебхук (см. §2).
- **Отправка сообщений** поддерживается только в Twitch (у YouTube/Kick/VK Play нужен OAuth с правом
  `chat:write`; это можно добавить в соответствующий адаптер).
- **Клипы Kick/YouTube** проигрываются через их embed; для сквозного скачивания нужен `yt-dlp`.
- Панель не имеет пароля: не открывайте порт 4555 в интернет, используйте её локально или в своей сети.
- Звук клипов Twitch-embed может требовать клика в браузере OBS; для надёжности используйте `yt-dlp`
  (клип уйдёт в плеер-источник как обычный поток).

---

## 11. Публикация на GitHub

Репозиторий уже подготовлен: есть `.gitignore` (токены и сборки не попадут), CI и автосборка релизов.

```bash
cd stream-hub
git init -b main                       # если ещё не инициализирован
git add -A
git commit -m "Stream Hub 1.0.0"
git remote add origin https://github.com/ВАШ_ЛОГИН/stream-hub.git
git push -u origin main
```

**Замените `madokayano`** на свой логин в бейджах вверху README (4 ссылки).

### Автоматические релизы
`.github/workflows/build.yml` собирает всё на стороне GitHub (Windows-раннер для установщика
и портативной, Ubuntu — для AppImage). Запуск:

```bash
git tag v1.0.0
git push origin v1.0.0
```

Через ~5 минут в разделе **Releases** появятся `StreamHub-Setup-1.0.0.exe`,
`StreamHub-<версия>-portable.exe` и `StreamHub-1.0.0-linux-x86_64.AppImage`.
Ещё есть `ci.yml`: на каждый пуш проверяет синтаксис и поднимает сервер, чтобы ловить поломки.

### Про безопасность
- `data/*.json` (токены DonationAlerts/DonateX/Twitch, баллы) **не коммитятся** — они в `.gitignore`.
- Никогда не кладите токены в код: только в интерфейсе настроек, они сохраняются локально.
- Если случайно закоммитили токен — перевыпустите его в кабинете сервиса и удалите файл из истории
  (`git filter-repo` или BFG).

### Лицензия
MIT — смотрите `LICENSE`. Можно свободно использовать, менять и распространять, в том числе платно,
с сохранением копирайта.

---

## 12. Сборка установщика

```bash
npm install
npm run icons      # перерисовать иконки (PIL) — уже сделано
npm run dist       # Windows: установщик + портативная → release/StreamHub-Setup-1.0.0.exe и StreamHub-1.0.0-portable.exe
npm run dist:all   # + Linux AppImage
npm run dist:dir   # только распакованная папка (release/win-unpacked)
```

Конфигурация сборки — в `package.json` → `build`:

- `appId` / `productName` — `gg.streamhub.app` / `Stream Hub`;
- NSIS: не one-click, выбор папки установки, русский язык по умолчанию (1059) + английский;
- свои баннеры установщика: `build/installer-sidebar.bmp`, `build/installer-header.bmp`;
- хуки установки — `build/installer.nsh`;
- в сборку не попадают `docs/`, `demo.html`, `release/`, тестовые данные.

Иконки: `build/make-icon.py` (приложение, .ico + .png), `build/make-installer-assets.py` (баннеры NSIS).

**Кросс-сборка Windows-инсталлятора под Linux** требует wine с 32-битными библиотеками
(`wine`, `wine32:i386`) — electron-builder запускает через него `rcedit`/`makensis`.
Под macOS собирать Windows-таргет нельзя, там нужен Windows или Linux/wine.

### Цифровая подпись (по желанию)
Приложение не подписано. Если появится сертификат — добавьте в `package.json`:

```json
"win": { "signtoolOptions": { "certificateFile": "cert.pfx", "certificatePassword": "…" } }
```
