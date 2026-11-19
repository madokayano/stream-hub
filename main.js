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
  donatex: {
    // External token лежит в кабинете: Настройки → API и доступ.
    // Открываем сразу эту страницу и забираем токен из localStorage/страницы.
    url: 'https://donatex.gg/dashboard/settings/api',
    done: /donatex\.gg\/dashboard/,
    grab: async (ses) => {
      const cookies = await ses.cookies.get({ domain: '.donatex.gg' });
      const jar = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      if (!jar) return null;
      // 1. пробуем найти токен прямо в localStorage кабинета
      try {
        const ls = await ses.executeJavaScript('JSON.stringify(Object.entries(localStorage).filter(([k,v]) => /token|api|external/i.test(k) || /^ey[A-Za-z0-9._-]{20,}$/.test(String(v))))');
        const pairs = JSON.parse(ls || '[]');
        const found = pairs.map(([, v]) => String(v)).find((v) => /^[\w.~-]{24,}$/.test(v) && !/^\{/.test(v));
        if (found) return { token: found, source: 'кабинет (localStorage)' };
      } catch { /* переходим ко второму способу */ }
      // 2. пробуем запросить токен у самого кабинета
      try {
        for (const path of ['/api/v1/user/external-token', '/api/v1/user/api-token']) {
          const r = await ses.executeJavaScript(`fetch('https://donatex.gg${path}', {credentials:'include'}).then(r => r.ok ? r.text() : '').catch(() => '')`);
          const m = String(r || '').match(/[A-Za-z0-9._~-]{24,}/);
          if (m) return { token: m[0], source: 'кабинет (запрос токена)' };
        }
      } catch { /* ниже — fallback */ }
      // 3. ничего не вышло — просим вставить руками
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
  donatex: {
    url: 'https://donatex.gg/',
    done: /donatex\.gg\/(?:dashboard|$|profile)/,
    grab: async (ses) => {
      const cookies = await ses.cookies.get({ domain: '.donatex.gg' });
      const t = cookies.find((c) => /token|session|auth/i.test(c.name) && c.value.length > 20);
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
    width: 520,
    height: 760,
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

  const tryGrab = async () => {
    if (!loginWin || loginWin.isDestroyed()) return;
    try {
      const ses = session.fromPartition(part);
      const got = await target.grab(ses);
      if (!got) return;
      const url = loginWin.webContents.getURL();
      // для Twitch/Kick/YouTube ждём, пока страница уйдёт со страницы логина
      if (!target.done.test(url) && !/donationalerts|donatex|donatepay/.test(platform)) return;
      const payload = { platform, ...got, done: true };
      if (win && !win.isDestroyed()) win.webContents.send('login-result', payload);
      loginWin.close();
    } catch { /* ignore */ }
  };

  loginWin.webContents.on('did-navigate', tryGrab);
  loginWin.webContents.on('did-navigate-in-page', tryGrab);
  loginWin.webContents.on('did-finish-load', () => setTimeout(tryGrab, 1200));

  loginWin.on('closed', () => {
    loginWin = null;
    if (win && !win.isDestroyed()) win.webContents.send('login-result', { platform: loginPlatform, cancelled: true });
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
