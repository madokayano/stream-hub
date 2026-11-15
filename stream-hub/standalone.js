'use strict';
/**
 * Запуск ядра без Electron: `npm run server`.
 * Панель — в браузере, оверлеи — в OBS Browser Source.
 */
const { createApp, logger } = require('./src/server');

const demo = process.argv.includes('--demo');
const core = createApp({ demo });

core.start().catch((err) => {
  logger.error(`Старт не удался: ${err.message}`);
  process.exit(1);
});

const shutdown = () => {
  logger.info('Остановка…');
  core.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (err) => logger.error(`unhandled: ${err?.message || err}`));
