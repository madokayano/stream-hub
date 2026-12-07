'use strict';
/**
 * «Проверка перед эфиром».
 *
 * Задача: стример нажимает ОДНУ кнопку и видит, всё ли готово, — вместо того
 * чтобы узнавать проблемы уже в эфире. Поэтому проверки написаны не как
 * «технический лог», а как список дел: что не готово, насколько это критично
 * и что именно нажать.
 *
 * Уровни:
 *   ok    — готово
 *   warn  — работать будет, но что-то пойдёт не так (например, нет прав на награды)
 *   fail  — в эфире это сломается
 */

const fs = require('fs');

/** Один пункт проверки */
function item(key, title, level, detail, fix) {
  return { ключ: key, пункт: title, уровень: level, подробно: detail || '', что_делать: fix || '' };
}

/**
 * @param {object} ctx  { state, twitch, youtube, kick, vkplay, donations, player, clips, scopes }
 */
async function preflight(ctx) {
  const { state, twitch, youtube, kick, vkplay, donations, player, clips } = ctx;
  const c = state.config;
  const out = [];

  // ── 1. Чат: без него программа бесполезна как мультичат ─────────────────
  const chatOn = [twitch.connected, youtube.connected, kick.connected, vkplay.connected].filter(Boolean).length;
  if (chatOn === 0) {
    out.push(item('chat', 'Чат подключён', 'fail',
      'Ни одна платформа не подключена — сообщения не приходят.',
      'Настройки → «Вход в аккаунты» → «Войти» у Twitch (или другой площадки).'));
  } else if (!c.twitch.enabled && c.twitch.enabled !== undefined && !twitch.accessToken) {
    out.push(item('chat', 'Чат подключён', 'warn',
      `Платформ в чате: ${chatOn}, но Twitch работает анонимно: писать в чат и отвечать ботом нельзя.`,
      'Вставьте токен Twitch: Настройки → «Вставить токен».'));
  } else {
    out.push(item('chat', 'Чат подключён', 'ok', `Платформ в чате: ${chatOn}.`));
  }

  // ── 2. Twitch-токен ─────────────────────────────────────────────────────
  if (!twitch.accessToken) {
    out.push(item('twitch_token', 'Вход в Twitch', 'warn',
      'Токена нет: команды работают, но ответы бота и награды — нет.',
      'Настройки → «Вставить токен» (или «Войти (награды)»).'));
  } else {
    const scopes = ctx.scopes || [];
    const canRead = scopes.includes('channel:read:redemptions');
    const canManage = scopes.includes('channel:manage:redemptions');
    out.push(item('twitch_token', 'Вход в Twitch', 'ok',
      `Права: ${scopes.length ? scopes.join(', ') : 'неизвестны'}`
      + `${canManage ? ' (можно управлять наградами)' : canRead ? ' (награды только для чтения)' : ''}.`));
  }

  // ── 3. Клипы ────────────────────────────────────────────────────────────
  // Клипы создаются через Twitch Helix и требуют права clips:edit.
  // Узнаём это по уже известным правам, не дёргая Twitch лишний раз.
  const clipScopes = ctx.scopes || [];
  if (c.clips?.autoCreate) {
    const canClip = clipScopes.includes('clips:edit');
    if (!twitch.accessToken) {
      out.push(item('clips', 'Создание клипов', 'warn',
        'Клипы включены, но токена Twitch нет — !clip не сработает.',
        'Вставьте токен с правом clips:edit либо выключите «Разрешить !clip из чата».'));
    } else {
      out.push(item('clips', 'Создание клипов', canClip ? 'ok' : 'fail',
        canClip
          ? 'Клипы включены, право clips:edit есть.'
          : 'Клипы включены, но у токена нет права clips:edit — !clip не сработает.',
        canClip ? '' : 'Вставьте токен с правом clips:edit либо выключите «Разрешить !clip из чата».'));
    }
  } else {
    out.push(item('clips', 'Создание клипов', 'ok', 'Клипы из чата отключены — проверять нечего.'));
  }

  // ── 4. Музыка: чем вообще можно поставить трек ─────────────────────────
  const ytdlp = await player.resolver.detectYtdlp().catch(() => null);
  const hasLocal = Boolean(c.tracks?.localFolder && fs.existsSync(c.tracks.localFolder));
  if (ytdlp || hasLocal) {
    out.push(item('tracks', 'Источник треков', 'ok',
      `yt-dlp: ${ytdlp ? 'найден' : 'нет'}${hasLocal ? ' · локальная папка: есть' : ''}.`));
  } else {
    out.push(item('tracks', 'Источник треков', 'fail',
      'Ни yt-dlp, ни локальной папки с музыкой: ссылки YouTube и поиск по названию не сработают.',
      'Вкладка «Треки» → «Скачать yt-dlp», или укажите локальную папку в настройках.'));
  }

  // ── 5. Награды Twitch за баллы ─────────────────────────────────────────
  const rw = c.twitchRewards || {};
  if (!rw.enabled) {
    out.push(item('rewards', 'Награды за баллы', 'ok', 'Выключены в настройках — это нормально, если заказы идут командами.'));
  } else if (!rw.rewardId) {
    out.push(item('rewards', 'Награды за баллы', 'warn',
      'Заказ за баллы включён, но награда не выбрана — заказы приниматься не будут.',
      '«Показать награды канала» → «Использовать» у нужной награды.'));
  } else if (!twitch.accessToken) {
    out.push(item('rewards', 'Награды за баллы', 'fail',
      `Награда выбрана, но токена нет — заказы не прочитаются.`,
      'Вставьте токен с правом channel:read:redemptions.'));
  } else {
    const scopes = ctx.scopes || [];
    const skip = rw.skipQueue !== false;
    const canManage = scopes.includes('channel:manage:redemptions');
    if (skip) {
      out.push(item('rewards', 'Награды за баллы', canManage ? 'ok' : 'warn',
        `Награда включена, баллы списываются сразу. ${canManage
          ? 'Права на управление есть — награды можно закрывать и возвращать баллы.'
          : 'Права на управление нет: если трек не поставится, баллы вернуть автоматически нельзя.'}`,
        canManage ? '' : 'Либо войдите токеном с channel:manage:redemptions, либо помните про ручной возврат баллов.'));
    } else {
      out.push(item('rewards', 'Награды за баллы', canManage ? 'ok' : 'fail',
        `Награда в режиме очереди: чтобы закрывать заказы, нужно право channel:manage:redemptions. `
        + (canManage ? 'Оно есть.' : 'А его нет — заказы зависнут в «обработке».'),
        canManage ? '' : 'Включите «Баллы списываются сразу» у награды или войдите токеном с управлением наградами.'));
    }
  }

  // ── 6. Донаты ───────────────────────────────────────────────────────────
  const d = c.donations || {};
  const dOn = [d.donationAlerts?.enabled, d.donatePay?.enabled, d.donateX?.enabled].filter(Boolean).length;
  if (dOn === 0) {
    out.push(item('donations', 'Донаты', 'ok', 'Ни один сервис донатов не включён — если не нужны, так и должно быть.'));
  } else {
    // у DonationAlerts и DonateX это сокеты, у DonatePay — опрос по таймеру
    const alive = [
      donations.da?.connected,
      donations.dx?.connected,
      Boolean(donations.pollTimer),
    ].filter(Boolean).length;
    out.push(item('donations', 'Донаты', alive ? 'ok' : 'warn',
      `Включено сервисов: ${dOn}, активно соединений: ${alive}.`,
      alive ? '' : 'Проверьте токены в настройках донатов — соединение не установилось.'));
  }

  // ── 7. Порт и адрес панели ──────────────────────────────────────────────
  out.push(item('port', 'Локальный сервер', 'ok',
    `Панель и оверлеи на http://localhost:${c.port}/ (порт ${c.port}).`));

  // ── 8. Папка данных: туда пишутся баллы и настройки ─────────────────────
  try {
    const { DATA_DIR } = require('./state');
    fs.accessSync(DATA_DIR, fs.constants.W_OK);
    out.push(item('data', 'Папка данных', 'ok', DATA_DIR));
  } catch (err) {
    out.push(item('data', 'Папка данных', 'fail',
      `Папка данных недоступна для записи: ${err.message}`,
      'Выберите папку, куда есть права на запись (не «Program Files»).'));
  }

  // ── 9. Очередь и состояние плеера ───────────────────────────────────────
  if (player.current) {
    out.push(item('player', 'Плеер', 'ok', `Играет: ${player.current.title} · в очереди ${player.queue.length}.`));
  } else if (player.queue.length) {
    out.push(item('player', 'Плеер', 'warn',
      `Треки в очереди есть (${player.queue.length}), но ничего не играет.`,
      'Проверьте источник «Браузер» с оверлеем player.html в OBS — трек запускается там.'));
  } else {
    out.push(item('player', 'Плеер', 'ok', 'Очередь пуста, ничего не играет — это нормально до первого заказа.'));
  }

  const fails = out.filter((x) => x.уровень === 'fail').length;
  const warns = out.filter((x) => x.уровень === 'warn').length;
  return {
    ok: fails === 0,
    итог: fails
      ? `Не готово к эфиру: ${fails} ${plural(fails, 'проблема', 'проблемы', 'проблем')}${warns ? ` и ${warns} ${plural(warns, 'предупреждение', 'предупреждения', 'предупреждений')}` : ''}.`
      : warns
        ? `К эфиру в целом готово, но есть ${warns} ${plural(warns, 'предупреждение', 'предупреждения', 'предупреждений')}.`
        : 'Всё готово к эфиру.',
    провалов: fails,
    предупреждений: warns,
    проверки: out,
  };
}

function plural(n, one, few, many) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

module.exports = { preflight };
