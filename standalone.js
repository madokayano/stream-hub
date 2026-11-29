'use strict';
/**
 * Запуск ядра без Electron: `npm run demo` / `node standalone.js [--demo]`.
 * Панель — в браузере, оверлеи — в OBS Browser Source.
 *
 * Логика запуска одна и та же, что у `npm run server` (см. runCli в src/server.js).
 */
const { runCli } = require('./src/server');

runCli({ demo: process.argv.includes('--demo') });
