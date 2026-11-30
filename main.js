'use strict';
/**
 * Electron-обёртка: поднимает ядро внутри приложения и открывает панель.
 * Данные (конфиг, баллы, клипы) сохраняются в userData, а не в папку программы.
 */
const { app, BrowserWindow, shell, Menu, dialog, ipcMain, session } = require('electron');
const path = require('path');
const fs = require('fs');

// Куда складывать данные:
//  • портативная сборка (PORTABLE_EXECUTABLE_DIR) — папка «data» рядом с .exe,
//    чтобы конфиг и баллы ездили вместе с флешкой;
//  • обычная установка — userData, чтобы не терялись при обновлении.
const PORTABLE_DIR = process.env.PORTABLE_EXECUTABLE_DIR;
process.env.STREAMHUB_DATA = PORTABLE_DIR
  ? path.join(PORTABLE_DIR, 'data')
  : path.join(app.getPath('userData'), 'data');
fs.mkdirSync(process.env.STREAMHUB_DATA, { recursive: true });

const { createApp, logger } = require('./src/server');

let win = null;
let core = null;

// Один экземпляр: второй запуск просто фокусирует окно (иначе порт будет занят)
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}

async function boot() {
  core = createApp({ demo: process.argv.includes('--demo') });

  // для установленной версии: папка с музыкой и пример трека лежат в userData,
  // чтобы зритель мог сразу заказать локальный файл без настройки путей
  const musicDir = path.join(process.env.STREAMHUB_DATA, 'music');
  fs.mkdirSync(musicDir, { recursive: true });
  if (!core.state.config.tracks.localFolder) {
    core.state.updateConfig({ tracks: { localFolder: musicDir } });
  }

  try {
    await core.start();
  } catch (err) {
    dialog.showErrorBox('Stream Hub', `Не удалось запустить сервер: ${err.message}\n\nВозможно, порт ${core.state.config.port} занят.`);
    app.quit();
    return;
  }

  win = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1040,
    minHeight: 680,
    backgroundColor: '#0d0e13',
    title: 'Stream Hub',
    autoHideMenuBar: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  win.loadURL(`http://localhost:${core.state.config.port}/`);
  win.on('closed', () => { win = null; });

  // внешние ссылки — в системный браузер
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url) && !url.includes('localhost')) { shell.openExternal(url); return { action: 'deny' }; }
    return { action: 'allow' };
  });
}


/**
 * Окно входа в платформу.
 * Пользователь вводит логин/пароль на настоящей странице сервиса — пароль
 * никуда не сохраняется, мы видим только cookie/токен, который выдаёт сам сервис.
 * Результат возвращается в панель через event 'login-result'.
 */
const LOGIN_TARGETS = {
  twitch: {
    url: 'https://www.twitch.tv/login',
    done: /twitch\.tv\/(?:\?|$|directory|settings)/,
    grab: async (ses) => {
      const cookies = await ses.cookies.get({ domain: '.twitch.tv' });
      const auth = cookies.find((c) => c.name === 'auth-token');
      return auth ? { token: auth.value } : null;
    },
  },
  kick: {
    url: 'https://kick.com/',
    done: /kick\.com\/(?:$|dashboard|\?)/,
    grab: async (ses) => {
      const cookies = await ses.cookies.get({ domain: '.kick.com' });
      const st = cookies.find((c) => c.name === 'session_token');
      return st ? { token: st.value } : null;
    },
  },
  youtube: {
    url: 'https://accounts.google.com/ServiceLogin?service=youtube',
    done: /youtube\.com\/(?:$|feed|watch|\?)/,
    grab: async (ses) => {
      const cookies = await ses.cookies.get({ domain: '.youtube.com' });
      if (!cookies.length) return null;
      const names = ['SAPISID', '__Secure-3PSID', 'SID', '__Secure-1PSID', 'HSID', 'SSID', 'APISID', '__Secure-3PAPISID'];
      const picked = cookies.filter((c) => names.includes(c.name));
      if (!picked.some((c) => c.name === 'SAPISID')) return null;
      const cookieStr = picked.map((c) => `${c.name}=${c.value}`).join('; ');
      // SAPISIDHASH нужен YouTube для авторизованных запросов
      const ts = Math.floor(Date.now() / 1000);
      const sapisid = picked.find((c) => c.name === 'SAPISID')?.value || '';
      const hash = require('crypto').createHash('sha1').update(`${ts} ${sapisid} https://www.youtube.com`).digest('hex');
      return { cookie: cookieStr, extra: { authorization: `SAPISIDHASH ${ts}_${hash}` } };
    },
  },
  yandex: {
    url: 'https://passport.yandex.ru/auth?retpath=https%3A%2F%2Fmusic.yandex.ru',
    done: /music\.yandex\.(ru|com)/,
    grab: async (ses) => {
      const cookies = await ses.cookies.get({ domain: '.yandex.ru' });
      if (!cookies.length) return null;
      // нужны сессионные cookie Яндекса
      const need = ['Session_id', 'sessionid2', 'yandex_login'];
      const picked = cookies.filter((c) => need.includes(c.name) || /^(Session_id|sessionid)/i.test(c.name));
      if (!picked.some((c) => /session/i.test(c.name))) return null;
      const cookieStr = picked.map((c) => `${c.name}=${c.value}`).join('; ');
      const login = picked.find((c) => c.name === 'yandex_login')?.value || '';
      return { cookie: cookieStr, login };
    },
  },
  vk: {
    // ВК Музыка: чтобы узнать НАЗВАНИЕ трека по ссылке вида vk.com/audio-123_456,
    // нужны куки сессии. Пароль никуда не передаётся — забираем только куки,
    // которые выдаёт сам ВК после обычного входа на сайте.
    //
    // ВАЖНО: `p` лежит на домене login.vk.ru, `remixsid` — на vk.ru.
    // Это две разные записи, и без `p` ВК не выдаёт токен (unauthorized).
    url: 'https://vk.com/feed',
    done: /vk\.(com|ru)\/(?:feed|audio|music|im|vkmusic|away)/,
    grab: async (ses) => {
      const list = [
        ...await ses.cookies.get({ domain: '.vk.com' }),
        ...await ses.cookies.get({ domain: 'login.vk.com' }),
        ...await ses.cookies.get({ domain: '.vk.ru' }),
        ...await ses.cookies.get({ domain: 'login.vk.ru' }),
      ];
      const find = (...names) => list.filter((c) => names.includes(c.name) && c.value);
      const user = find('remixuserid')[0];
      const login = find('remixlogin')[0];
      /**
       * ВАЖНО: ВК выдаёт `remixsid` ДАЖЕ АНОНИМНОМУ посетителю. Раньше мы
       * забирали её сразу, как только она появлялась, — то есть гостевую
       * сессию. ВК отвечал «unauthorized», и вход не работал никогда.
       * Признак настоящего входа — кука remixuserid (или remixlogin):
       * она появляется только после авторизации.
       */
      if (!user && !login) return null;

      const session = find('remixsid', 'remixnsid', 'remixdsid')[0];
      if (!session) return null;
      const p = find('p')[0];
      // cookie целиком — ВК требует именно тот заголовок, с которым идёт
      // запрос web_token, а не только p + remixsid
      const jar = [...new Set(list.filter((c) => /^(remix|p$|sui|httoken)/.test(c.name))
        .map((c) => `${c.name}=${c.value}`))].join('; ');
      return {
        p: p ? p.value : '',
        remixsid: session.value,
        // остальные сессионные куки — движок перебирает их сам
        remixnsid: (find('remixnsid')[0] || {}).value || '',
        remixdsid: (find('remixdsid')[0] || {}).value || '',
        login: login ? login.value : '',
        userId: user ? user.value : '',
        cookie: jar,
        source: p ? 'куки входа ВК (p + remixsid)' : 'куки входа ВК (без p — попробуем всё равно)',
      };
    },
  },
  donatex: {
    // External token лежит в кабинете: Настройки → API и доступ.
    // Просто открыть страницу мало — токен в HTML не лежит, кабинет тянет его
    // запросом. Поэтому: перехватываем ответы кабинета и подсматриваем токен
    // в запросах самого кабинета (он ходит в API с этим токеном).
    url: 'https://donatex.gg/dashboard/settings/api',
    done: /donatex\.gg\/dashboard/,
    grab: async (ses) => {
      // 1) перехват: собираем всё, что кабинет отправляет в заголовках/адресах
      try {
        const found = await ses.executeJavaScript(`(() => {
          const out = [];
          // уже сделанные запросы
          try {
            for (const e of performance.getEntriesByType('resource')) {
              if (!/donatex\.gg\/api/i.test(e.name)) continue;
              out.push(e.name);
            }
          } catch (e) {}
          // запросы, которые пойдут дальше
          if (!window.__shHooked) {
            window.__shHooked = true;
            const orig = window.fetch;
            window.fetch = function (...args) {
              try {
                const u = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
                const h = (args[1] && args[1].headers) || {};
                window.__shSeen = window.__shSeen || [];
                window.__shSeen.push(u + ' | ' + JSON.stringify(h));
              } catch (e) {}
              return orig.apply(this, args);
            };
            const xo = XMLHttpRequest.prototype.setRequestHeader;
            XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
              try {
                window.__shSeen = window.__shSeen || [];
                window.__shSeen.push('xhr:' + k + '=' + v);
              } catch (e) {}
              return xo.apply(this, arguments);
            };
          }
          return JSON.stringify({ресурсы: out.slice(-40), перехвачено: (window.__shSeen||[]).slice(-40)});
        })()`);
        const data = JSON.parse(found || '{}');
        const pool = [...(data.ресурсы || []), ...(data.перехвачено || [])].join('\n');
        // external token: длинная строка латиницы/цифр
        const m = pool.match(/(?:access_token|token|external[_-]?token)["'=:\s]+([A-Za-z0-9._~-]{24,})/i)
             || pool.match(/[?&](?:access_token|token)=([A-Za-z0-9._~-]{24,})/i);
        if (m) return { token: m[1], source: 'перехват запросов кабинета' };
      } catch { /* идём дальше */ }

      // 2) прямой запрос профиля с cookie кабинета — в ответе бывает токен
      try {
        const r = await ses.executeJavaScript(`fetch('https://donatex.gg/api/v1/user/me', {credentials:'include'})
          .then(r => r.ok ? r.text() : '').catch(() => '')`);
        const m = String(r || '').match(/"?(?:token|externalToken|apiToken)"?\s*:\s*"([A-Za-z0-9._~-]{24,})"/i);
        if (m) return { token: m[1], source: 'ответ кабинета' };
      } catch { /* ниже — ручной путь */ }

      // 3) не вышло — пусть страница останется открытой, токен вставим руками
      return null;
    },
  },
  donationalerts: {
    url: 'https://www.donationalerts.com/dashboard',
    done: /donationalerts\.com\/(?:dashboard|$)/,
    grab: async (ses) => {
      const cookies = await ses.cookies.get({ domain: '.donationalerts.com' });
      const t = cookies.find((c) => /token|remember/i.test(c.name) && c.value.length > 20);
      return t ? { token: t.value } : null;
    },
  },
  donatepay: {
    url: 'https://donatepay.ru/',
    done: /donatepay\.ru\/(?:dashboard|$)/,
    grab: async (ses) => {
      const cookies = await ses.cookies.get({ domain: '.donatepay.ru' });
      const t = cookies.find((c) => /token|session|auth/i.test(c.name) && c.value.length > 20);
      return t ? { token: t.value } : null;
    },
  },
};

let loginWin = null;
let loginPlatform = null;

async function openLoginWindow(platform) {
  const target = LOGIN_TARGETS[platform];
  if (!target) throw new Error(`Вход для «${platform}» не поддерживается`);

  if (loginWin && !loginWin.isDestroyed()) { loginWin.focus(); return { opened: true }; }

  loginPlatform = platform;
  // отдельная сессия, чтобы не смешивать аккаунты разных платформ
  const part = `persist:login-${platform}`;
  loginWin = new BrowserWindow({
    // ВК показывает ленту и плеер — в узком окне это неудобно
    width: platform === 'vk' ? 980 : 520,
    height: platform === 'vk' ? 820 : 760,
    parent: win || undefined,
    modal: false,
    title: `Вход — ${platform}`,
    autoHideMenuBar: true,
    webPreferences: {
      partition: part,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  loginWin.loadURL(target.url);

  let grabbed = false;   // токен уже отдан — второй раз не отдаём
  let closedByUs = false; // окно закрыли мы сами, а не пользователь

  const tryGrab = async () => {
    if (grabbed || closedByUs) return;
    if (!loginWin || loginWin.isDestroyed()) return;
    try {
      const ses = session.fromPartition(part);
      const url = loginWin.webContents.getURL();
      // ВАЖНО: для ВК проверяем адрес ДО того, как забирать куки.
      // Пока в окне страница входа, ВК уже выдаёт гостевую remixsid —
      // её нельзя принимать за вход. Ждём именно загруженную ленту.
      if (platform === 'vk' && /login|vkid|\.vk\.(ru|com)\/?$|^https:\/\/(www\.)?vk\.(com|ru)\/?$/i.test(url)
        && !/(feed|audio|music|im|vkmusic|away)/i.test(url)) {
        return;
      }
      const got = await target.grab(ses);
      if (!got) return;
      grabbed = true;
      // для Twitch/Kick/YouTube ждём, пока страница уйдёт со страницы логина
      if (!target.done.test(url) && !/donationalerts|donatex|donatepay/.test(platform)) {
        grabbed = false; // ещё не финиш — не блокируем следующие попытки
        return;
      }
      // небольшая пауза: куки дописываются асинхронно и могут отставать
      // от момента отрисовки ленты; без неё ВК отвечал «unauthorized»
      const settle = platform === 'vk' ? 1500 : 0;
      setTimeout(() => {
        const payload = { platform, ...got, done: true, source: got.source || 'автоматически' };
        if (win && !win.isDestroyed()) win.webContents.send('login-result', payload);
        closedByUs = true;
        try { loginWin?.close(); } catch { /* ignore */ }
      }, settle);
    } catch { /* ignore */ }
  };

  loginWin.webContents.on('did-navigate', tryGrab);
  loginWin.webContents.on('did-navigate-in-page', tryGrab);
  loginWin.webContents.on('did-finish-load', () => setTimeout(tryGrab, 1200));

  // Закрытие руками = «не вышло». Сообщаем в панель причину, чтобы она
  // предложила вставить токен, а не делала вид, что всё хорошо.
  loginWin.on('closed', () => {
    loginWin = null;
    // если мы только что сами отдали токен и закрыли окно — сообщать нечего
    if (closedByUs || grabbed) { loginPlatform = null; return; }
    if (win && !win.isDestroyed()) {
      win.webContents.send('login-result', {
        platform: loginPlatform,
        cancelled: true,
        reason: 'не удалось забрать токен автоматически',
      });
    }
    loginPlatform = null;
  });

  return { opened: true };
}

ipcMain.handle('open-login', async (event, platform) => {
  try {
    return await openLoginWindow(String(platform || '').toLowerCase());
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('get-app-info', () => ({
  version: app.getVersion(),
  electron: true,
  platform: process.platform,
}));

function buildMenu() {
  const openOverlay = (page) => win?.loadURL(`http://localhost:${core.state.config.port}/overlay/${page}`);
  const template = [
    {
      label: 'Панель',
      submenu: [
        { label: 'Мультичат', click: () => win?.loadURL(`http://localhost:${core.state.config.port}/`) },
        { label: 'Плеер-источник (для OBS)', click: () => openOverlay('player.html') },
        { type: 'separator' },
        { role: 'reload', label: 'Обновить' },
        { role: 'toggleDevTools', label: 'Инструменты разработчика' },
        { type: 'separator' },
        { role: 'quit', label: 'Выход' },
      ],
    },
    {
      label: 'Сервис',
      submenu: [
        { label: 'Открыть папку с данными', click: () => shell.openPath(process.env.STREAMHUB_DATA) },
        { label: 'Открыть OBS-оверлеи в браузере', click: () => shell.openExternal(`http://localhost:${core.state.config.port}/overlays.html`) },
        { type: 'separator' },
        {
          label: 'Скопировать URL панели для OBS',
          click: () => require('electron').clipboard.writeText(`http://localhost:${core.state.config.port}/`),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(async () => {
  await boot();
  buildMenu();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) boot(); });
});

app.on('window-all-closed', () => {
  try { core?.stop(); } catch { /* ignore */ }
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => { try { core?.stop(); } catch { /* ignore */ } });
process.on('uncaughtException', (err) => logger.error(`uncaught: ${err.message}`));
