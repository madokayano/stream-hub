'use strict';
/**
 * Electron-обёртка: поднимает ядро внутри приложения и открывает панель.
 * Данные (конфиг, баллы, клипы) сохраняются в userData, а не в папку программы.
 */
const { app, BrowserWindow, shell, Menu, dialog } = require('electron');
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
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });

  win.loadURL(`http://localhost:${core.state.config.port}/`);
  win.on('closed', () => { win = null; });

  // внешние ссылки — в системный браузер
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url) && !url.includes('localhost')) { shell.openExternal(url); return { action: 'deny' }; }
    return { action: 'allow' };
  });
}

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
