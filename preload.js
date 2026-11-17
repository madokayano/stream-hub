'use strict';
/**
 * Мост между панелью (http://localhost:4555) и Electron.
 * Панель — обычная веб-страница, у неё нет доступа к Node.
 * Здесь мы аккуратно отдаём только две вещи:
 *   • HubLogin.open(platform)  — открыть окно входа в платформу
 *   • HubLogin.onResult(fn)    — получить токен, когда вход завершён
 * Пароли не читаются и не передаются: платформа сама выдаёт cookie/токен.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('HubLogin', {
  /** Доступно ли окно входа (только в установленном приложении) */
  available: true,

  /** Открыть окно входа. platform: twitch | kick | youtube | donationalerts | donatex | donatepay */
  open: (platform) => ipcRenderer.invoke('open-login', platform),

  /** Подписка на результат. Возвращает функцию отписки. */
  onResult: (fn) => {
    const handler = (_event, payload) => { try { fn(payload); } catch { /* ignore */ } };
    ipcRenderer.on('login-result', handler);
    return () => ipcRenderer.removeListener('login-result', handler);
  },

  /** Версия приложения и признак сборки */
  info: () => ipcRenderer.invoke('get-app-info'),
});
