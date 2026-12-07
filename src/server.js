'use strict';
/**
 * HTTP + WebSocket сервер Stream Hub.
 * Панель управления и OBS-оверлеи — это одна и та же раздача статики,
 * но оверлеи открываются на /overlay/... и работают без панели.
 */
const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const { State } = require('./state');
const { Bus, attachWebSocket } = require('./bus');
const { TwitchAdapter } = require('./adapters/twitch');
const { YouTubeAdapter } = require('./adapters/youtube');
const { KickAdapter } = require('./adapters/kick');
const { VkPlayAdapter } = require('./adapters/vkplay');
const { DonationHub } = require('./donations');
const { TrackQueue } = require('./tracks');
const { ClipService } = require('./clips');
const { CommandEngine } = require('./commands');
const goal = require('./goal');
const { PointsRewards } = require('./rewards');
const { preflight } = require('./preflight');

/**
 * Логгер: пишет и в консоль, и в файл data/stream-hub.log.
 * Файл нужен, чтобы можно было прислать журнал, когда что-то не работает.
 * Сам подрезается: больше 2 МБ — старые записи отбрасываются.
 */
const fsLog = require('fs');
const pathLog = require('path');
const LOG_FILE = pathLog.join(require('./state').DATA_DIR, 'stream-hub.log');
const LOG_MAX = 2 * 1024 * 1024;

function writeLogLine(line) {
  try {
    if (fsLog.existsSync(LOG_FILE) && fsLog.statSync(LOG_FILE).size > LOG_MAX) {
      const keep = fsLog.readFileSync(LOG_FILE, 'utf8').slice(-Math.floor(LOG_MAX * 0.6));
      fsLog.writeFileSync(LOG_FILE, `--- журнал подрезан ${new Date().toISOString()} ---\n${keep}`);
    }
    fsLog.appendFileSync(LOG_FILE, line + '\n');
  } catch { /* если файл недоступен — не роняем программу */ }
}

const stamp = () => new Date().toLocaleString('ru-RU');
const logger = {
  info: (m) => { console.log(`[${new Date().toLocaleTimeString()}] ${m}`); writeLogLine(`${stamp()} INFO  ${m}`); },
  warn: (m) => { console.warn(`[${new Date().toLocaleTimeString()}] ⚠ ${m}`); writeLogLine(`${stamp()} WARN  ${m}`); },
  error: (m) => { console.error(`[${new Date().toLocaleTimeString()}] ✖ ${m}`); writeLogLine(`${stamp()} ERROR ${m}`); },
};

let demoTimer = null;
/** Демо-чат: чтобы интерфейс и оверлеи можно было проверить без реальных платформ */
function startDemoChat(bus) {
  if (demoTimer) return;
  const users = [
    { platform: 'twitch', user: 'NightFox', color: '#a970ff' },
    { platform: 'kick', user: 'kotleta_2007', color: '#53fc18' },
    { platform: 'youtube', user: 'SanyaPlay', color: null },
    { platform: 'vkplay', user: 'Mira', color: '#79b6ff' },
  ];
  const lines = ['привет всем!', 'что за трек играет?', '!баллы', '!sr https://youtu.be/dQw4w9WgXcQ', '!queue', 'залетел на стрим', 'вруби музон'];
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  demoTimer = setInterval(() => {
    const u = pick(users);
    bus.emitEvent('chat', {
      platform: u.platform,
      id: `demo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      user: u.user,
      userColor: u.color,
      text: pick(lines),
      badges: u.platform === 'twitch' ? ['moderator'] : [],
      isMod: u.platform === 'twitch',
      isOwner: false,
      ts: Date.now(),
    });
  }, 7000);
  demoTimer.unref?.();
}

function localAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

function createApp({ demo = false } = {}) {
  const state = new State();
  const bus = new Bus();

  const twitch = new TwitchAdapter(bus, state, logger);
  const youtube = new YouTubeAdapter(bus, state, logger);
  const kick = new KickAdapter(bus, state, logger);
  const vkplay = new VkPlayAdapter(bus, state, logger);
  const donations = new DonationHub(bus, state, logger);
  const player = new TrackQueue(bus, state, logger);
  const clips = new ClipService(bus, state, logger, twitch, player);
  const commands = new CommandEngine({ bus, state, logger, player, clips, twitch, donations });
  // заказ треков за баллы канала Twitch — без команд (награды)
  const rewards = new PointsRewards({ bus, state, logger, twitch, player });

  // ── связка событий ────────────────────────────────────────────────────────
  // каждый донат двигает полоску — оверлей получает свежие цифры сразу
  bus.on('donation', () => {
    try { bus.emitEvent('goal', goal.snapshot(state, donations)); } catch { /* ignore */ }
  });

  bus.on('client-message', async (msg, ws) => {
    // клиент-плеер подтверждает окончание трека
    if (msg?.type === 'player-ended') player.onEnded(msg.trackId);
    if (msg?.type === 'player-time') {
      const { trackId, seconds } = msg.payload || {};
      if (trackId && player.current?.id === trackId && Number.isFinite(seconds)) {
        player.startedAt = Date.now() - seconds * 1000;
      }
    }
  });

  const live = () => {
    // не дублируем обработчики при повторном старте
    bus.removeAllListeners('chat-message');
    bus.removeAllListeners('donation-message');
    bus.on('chat-message', (msg) => {
      commands.onChat(msg).catch((err) => logger.error(`[commands] ${err.message}`));
    });
    bus.on('donation-message', (donation) => {
      commands.onDonation(donation).catch((err) => logger.error(`[donation] ${err.message}`));
    });

    twitch.start();
    setTimeout(() => { try { rewards.start(); } catch (e) { logger.warn(`[rewards] ${e.message}`); } }, 2500);
    youtube.start();
    kick.start();
    vkplay.start();
    donations.start(demo);
    if (demo) startDemoChat(bus);
    logger.info(`[core] старт. Порт ${state.config.port}. yt-dlp: проверяется лениво`);
  };

  // снапшот плеера для новых WS-клиентов (плеер-оверлей, панель после перезагрузки)
  bus.snapshotProvider = () => player.snapshot();

  // ── Express ───────────────────────────────────────────────────────────────
  // адаптеры эмитят 'chat'/'donation' → перенаправляем в движок команд
  bus.on('packet', (packet) => {
    if (packet.type === 'chat') bus.emit('chat-message', packet.payload);
    if (packet.type === 'donation') bus.emit('donation-message', packet.payload);
  });

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Ошибки разбора JSON: по умолчанию Express отдаёт HTML со стектрейсом
  // (и засоряет журнал). Нам нужен обычный JSON, как у остальных API.
  app.use((err, req, res, next) => {
    if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
      return res.status(400).json({ ok: false, error: 'Некорректный JSON в запросе' });
    }
    return next(err);
  });

  /**
   * ВАЖНО: /api/state отдаёт токены замаскированными (''/«•••»), а панель
   * отправляет все поля формы обратно при каждом «Сохранить». Без этой чистки
   * маска затирала настоящие токены — и после любого сохранения настроек
   * отваливались донаты, Kick и YouTube. Пустые/маскированные значения
   * поэтому НЕ применяем, оставляем то, что уже сохранено.
   */
  const MASK_RE = /^(•+|•{2,}|•••)$/;
  function stripMaskedTokens(patch, current) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
    const out = { ...patch };
    for (const [k, v] of Object.entries(out)) {
      const cur = current?.[k];
      if (typeof v === 'string') {
        if (MASK_RE.test(v.trim()) || (v.trim() === '' && typeof cur === 'string' && cur !== '')) {
          out[k] = cur ?? '';
        }
      } else if (v && typeof v === 'object') {
        out[k] = stripMaskedTokens(v, cur);
      }
    }
    return out;
  }

  /** Конфиг для интерфейса: токены и cookie наружу не отдаём, только флаги. */
  function publicConfig() {
    const c = JSON.parse(JSON.stringify(state.config));
    if (c.twitch) { c.twitch.oauth = ''; c.twitch.userOauth = ''; c.twitch.clientSecret = ''; }
    if (c.youtube) c.youtube.cookie = '';
    if (c.yandex) c.yandex.cookie = '';
    if (c.vk) { c.vk.cookie = ''; c.vk.p = ''; c.vk.remixsid = ''; c.vk.remixnsid = ''; c.vk.remixdsid = ''; }
    if (c.kick) { c.kick.sessionToken = ''; c.kick.xsrf = ''; }
    if (c.donations) {
      for (const k of ['donationAlerts', 'donatePay', 'donateX']) {
        if (c.donations[k]?.token) c.donations[k].token = '•••';
      }
      if (c.donations.webhookSecret) c.donations.webhookSecret = '•••';
    }
    return c;
  }

  // Статика. Кэш отключён для js/css/html: иначе после обновления версии
  // OBS и браузер продолжают показывать старый интерфейс (это уже мешало).
  app.use(express.static(path.join(__dirname, '..', 'public'), {
    extensions: ['html'],
    etag: false,
    lastModified: false,
    setHeaders(res, filePath) {
      if (/\.(js|css|html?)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
      }
    },
  }));
  // страница-витрина со скриншотами (лежит в корне репозитория)
  app.get('/demo', (req, res) => res.sendFile(path.join(__dirname, '..', 'demo.html')));

  const ok = (res, data = {}) => res.json({ ok: true, ...data });
  const fail = (res, err, status = 400) => res.status(err.status || status).json({ ok: false, error: err.message });

  const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => fail(res, e));

  // ── состояние / конфиг ───────────────────────────────────────────────────
  app.get('/api/state', (req, res) => ok(res, {
    config: publicConfig(),
    player: player.snapshot(),
    clips: clips.summary(),
    pointsTop: state.topPoints(10),
    donations: donations.totals,
    adapters: {
      twitch: { connected: twitch.connected, hasToken: Boolean(twitch.accessToken) },
      youtube: { connected: youtube.connected, loggedIn: Boolean(state.config.youtube.cookie), liveId: state.config.youtube.liveId },
      kick: { connected: kick.connected, loggedIn: Boolean(state.config.kick.sessionToken) },
      vkplay: { connected: vkplay.connected },
      vk: { loggedIn: player.resolver.vk.hasLogin, login: state.config.vk?.login || '' },
      donatex: { connected: Boolean(donations.dx), enabled: Boolean(state.config.donations.donateX?.enabled) },
      donationalerts: { enabled: Boolean(state.config.donations.donationAlerts?.enabled), hasToken: Boolean(state.config.donations.donationAlerts?.token) },
      donatepay: { enabled: Boolean(state.config.donations.donatePay?.enabled), hasToken: Boolean(state.config.donations.donatePay?.token) },
    },
    goal: goal.snapshot(state, donations),
    chat: bus.recentChat(60),
    urls: {
      panel: `http://localhost:${state.config.port}/`,
      overlayChat: `http://localhost:${state.config.port}/overlay/chat.html`,
      overlayDonate: `http://localhost:${state.config.port}/overlay/donations.html`,
      overlayTracks: `http://localhost:${state.config.port}/overlay/nowplaying.html`,
      overlayClips: `http://localhost:${state.config.port}/overlay/clips.html`,
      overlayPlayer: `http://localhost:${state.config.port}/overlay/player.html`,
      overlayPlayerVideo: `http://localhost:${state.config.port}/overlay/player.html?video=1`,
      overlayGoal: `http://localhost:${state.config.port}/overlay/goal.html`,
      lan: localAddresses().map((ip) => `http://${ip}:${state.config.port}/`),
    },
  }));

  app.put('/api/config', wrap(async (req, res) => {
    const patch = stripMaskedTokens(req.body || {}, state.config);
    state.updateConfig(patch);
    ok(res, { config: publicConfig() });
  }));

  /**
   * Вход по токену без Client ID: проверяем токен у Twitch, узнаём логин
   * и сами заполняем канал/бот-аккаунт. Клиенту ничего вводить не нужно.
   */
  app.post('/api/twitch/login', wrap(async (req, res) => {
    const raw = String(req.body?.token || '').trim();
    const role = req.body?.role === 'bot' ? 'bot' : 'channel';
    const info = await twitch.validateToken(raw);
    if (!info.ok) throw new Error(info.error);

    const token = raw.startsWith('oauth:') ? raw : `oauth:${raw}`;
    const patch = { twitch: {} };

    if (role === 'bot') {
      patch.twitch.oauth = token;
      if (!state.config.twitch.username) patch.twitch.username = info.login;
    } else {
      patch.twitch.userOauth = token;
      patch.twitch.channel = info.login;
      if (!state.config.twitch.username) patch.twitch.username = info.login;
      state.saveTwitchAuth({
        accessToken: token.replace(/^oauth:/, ''),
        clientId: info.clientId || '',
        userId: info.userId || '',
        login: info.login || '',
        scopes: info.scopes || [],
        // срок жизни токена: по нему включается автопродление
        expiresAt: info.expiresIn ? Date.now() + Number(info.expiresIn) * 1000 : 0,
      });
    }

    state.updateConfig(patch);
    twitch.stop(); twitch.start();
    setTimeout(() => { try { twitch.start(); } catch {} }, 600);

    const scopes = info.scopes || [];
    const rewardsReady = TwitchAdapter.hasRewardScopes(scopes);
    ok(res, {
      login: info.login,
      userId: info.userId,
      scopes,
      role,
      channel: state.config.twitch.channel,
      username: state.config.twitch.username,
      // interface shouldn't guess: сразу говорим, хватает ли прав на награды
      rewardsReady,
      rewardsHint: rewardsReady ? '' : (scopes.length === 0
        ? 'Этот токен без прав (cookie от сайта) — награды и клипы работать не будут'
        : 'В токене нет channel:manage:redemptions — создать награду не получится'),
    });
  }));

  // какие права у текущего токена (для подсказок в интерфейсе)
  // ── Универсальный вход по кнопке ─────────────────────────────────────────
  /**
   * Принимает токены, добытые окном входа Electron (или вставленные руками).
   * Ничего не проверяет в сети — сохраняет и перезапускает адаптеры.
   * body: { token, cookie, channel, login, role }
   */
  app.post('/api/login/:platform', wrap(async (req, res) => {
    const platform = String(req.params.platform || '').toLowerCase();
    const b = req.body || {};
    const token = String(b.token || '').trim();
    const cookie = String(b.cookie || '').trim();
    const channel = String(b.channel || '').trim();
    const login = String(b.login || '').trim();

    const known = ['twitch', 'kick', 'youtube', 'yandex', 'vk', 'vkplay', 'donationalerts', 'donatex', 'donatepay'];
    if (!known.includes(platform)) throw new Error(`Неизвестная платформа: ${platform}`);

    if (platform === 'twitch') {
      // token может быть как «oauth:...», так и просто access_token из окна входа
      const raw = token || cookie;
      if (!raw) throw new Error('Не получили токен Twitch из окна входа');
      const info = await twitch.validateToken(raw);
      if (info.ok === false) throw new Error(info.error || 'Токен Twitch не подошёл');
      const tk = raw.startsWith('oauth:') ? raw : `oauth:${raw}`;
      state.updateConfig({ twitch: { userOauth: tk, oauth: tk, channel: info.login || channel, username: state.config.twitch.username || info.login } });
      state.saveTwitchAuth({ accessToken: tk.replace(/^oauth:/, ''), clientId: info.clientId || '', userId: info.userId || '' });
      twitch.stop(); twitch.start();
      return ok(res, { platform, login: info.login, scopes: info.scopes, channel: info.login || channel });
    }

    if (platform === 'kick') {
      if (!token) throw new Error('Не получили сессию Kick из окна входа');
      const slug = channel || login;
      state.updateConfig({ kick: { sessionToken: token, xsrf: b.xsrf || '', channel: slug, enabled: true } });
      kick.stop(); kick.start();
      return ok(res, { platform, channel: slug });
    }

    if (platform === 'youtube') {
      if (!cookie) throw new Error('Не получили cookie YouTube из окна входа');
      const liveId = channel || login || state.config.youtube.liveId;
      state.updateConfig({ youtube: { cookie, liveId, enabled: true } });
      youtube.stop(); youtube.start();
      return ok(res, { platform, liveId });
    }

    if (platform === 'yandex') {
      if (!cookie) throw new Error('Не получили cookie Яндекса из окна входа');
      state.updateConfig({ yandex: { cookie, login } });
      return ok(res, { platform, login });
    }

    /**
     * ВКонтакте: принимает куки из окна входа (p + remixsid) и сразу
     * проверяет, что из них получается токен. Нужен только для того,
     * чтобы узнать название трека по ссылке на аудиозапись.
     */
    if (platform === 'vk') {
      const jar = String(cookie || '');
      const p = String(b.p || '').trim();
      const remixsid = String(b.remixsid || '').trim();
      // ВК выдаёт remixsid и анониму — настоящий вход узнаём по remixuserid/remixlogin
      if (!b.userId && !login) {
        throw new Error(
          'ВКонтакте: окно закрылось до завершения входа (куки гостевые). '
          + 'Нажмите «Войти» ещё раз и дождитесь, пока в окне загрузится ВАША лента '
          + 'и аватарка — только после этого программа их забирает.',
        );
      }
      if (!remixsid && !jar) throw new Error('Не получили куки ВКонтакте из окна входа');
      const prev = state.config.vk || {};
      state.updateConfig({ vk: {
        cookie: jar,
        p,
        remixsid: remixsid || (b.remixnsid || '') || (b.remixdsid || ''),
        remixnsid: String(b.remixnsid || ''),
        remixdsid: String(b.remixdsid || ''),
        login: login || prev.login || '',
        userId: String(b.userId || ''),
      } });
      // сбрасываем кэш резолвера: старые куки больше не действуют
      try { player.resolver.vk.token = ''; player.resolver.vk.cache.clear(); } catch { /* ignore */ }
      const chk = await player.resolver.vk.checkLogin();
      if (!chk.ok) {
        // не приняли — возвращаем прежние куки, чтобы не сломать рабочий вход
        state.updateConfig({ vk: prev });
        try { player.resolver.vk.token = ''; } catch { /* ignore */ }
        throw new Error(`ВКонтакте: ${chk.error}. Откройте окно входа ещё раз и дождитесь, пока загрузится лента ВК.`);
      }
      logger.info(`[vk] вход выполнен${login ? ` (${login})` : ''} — названия треков будут из ВК`);
      return ok(res, { platform, login: login || state.config.vk?.login || '', checked: true });
    }

    if (platform === 'donatex') {
      if (!token) throw new Error('Не получили токен DonateX. Откройте кабинет → Настройки → API и доступ, скопируйте токен и вставьте вручную');
      const check = await donations.checkDonateX(token);
      state.updateConfig({ donations: { donateX: { enabled: true, token } } });
      await donations.restart?.();
      return ok(res, { platform, login: check.name, checked: true });
    }

    if (platform === 'donationalerts') {
      if (!token) throw new Error('Не получили токен DonationAlerts из окна входа');
      state.updateConfig({ donations: { donationAlerts: { enabled: true, token } } });
      donations.stop(); donations.start();
      return ok(res, { platform });
    }

    if (platform === 'donatepay') {
      if (!token) throw new Error('Не получили токен DonatePay из окна входа');
      state.updateConfig({ donations: { donatePay: { enabled: true, token } } });
      donations.stop(); donations.start();
      return ok(res, { platform });
    }

    if (platform === 'vkplay') {
      const channelUrl = channel || token;
      if (!channelUrl) throw new Error('Укажите ссылку на канал VK Play Live');
      state.updateConfig({ vkplay: { enabled: true, channelUrl } });
      vkplay.stop(); vkplay.start();
      return ok(res, { platform, channelUrl });
    }

    throw new Error('Вход для этой платформы пока не поддерживается');
  }));

  // выход: стираем сохранённые токены платформы
  app.post('/api/logout/:platform', wrap(async (req, res) => {
    const p = String(req.params.platform || '').toLowerCase();
    if (p === 'twitch') {
      state.updateConfig({ twitch: { oauth: '', userOauth: '' } });
      // ВАЖНО: раньше refreshToken и expiresAt оставались — после «Выйти»
      // токен продолжал обновляться сам, и доступ фактически не пропадал.
      state.saveTwitchAuth({
        accessToken: '', refreshToken: '', expiresAt: 0, scopes: [],
        clientId: '', userId: '', login: '',
      });
      twitch.stop();
    } else if (p === 'kick') {
      state.updateConfig({ kick: { sessionToken: '', xsrf: '' } });
      kick.stop();
    } else if (p === 'vk') {
      state.updateConfig({ vk: { cookie: '', p: '', remixsid: '', remixnsid: '', remixdsid: '', login: '', userId: '' } });
      try { player.resolver.vk.token = ''; player.resolver.vk.cache.clear(); } catch { /* ignore */ }
    } else if (p === 'youtube') {
      state.updateConfig({ youtube: { cookie: '' } });
      youtube.stop();
    } else if (p === 'donationalerts') {
      state.updateConfig({ donations: { donationAlerts: { token: '', enabled: false } } });
      donations.stop(); donations.start();
    } else if (p === 'donatex') {
      state.updateConfig({ donations: { donateX: { token: '', enabled: false } } });
      donations.stop(); donations.start();
    } else if (p === 'donatepay') {
      state.updateConfig({ donations: { donatePay: { token: '', enabled: false } } });
      donations.stop(); donations.start();
    }
    ok(res, { platform: p, loggedOut: true });
  }));

  app.get('/api/twitch/whoami', wrap(async (req, res) => {
    const info = await twitch.botLogin();
    if (!info || info.ok === false) throw new Error(info?.error || 'Токен не задан');
    ok(res, info);
  }));

  app.post('/api/restart', wrap(async (req, res) => {
    twitch.stop(); youtube.stop(); kick.stop(); vkplay.stop(); donations.stop(); rewards.stop();
    live();
    ok(res);
  }));

  // ── чат ──────────────────────────────────────────────────────────────────
  app.post('/api/chat', wrap(async (req, res) => {
    const text = String(req.body.text || '').trim();
    if (!text) throw new Error('Пустое сообщение');
    const platform = req.body.platform || 'manual';

    const msg = {
      platform,
      user: req.body.user || 'стример',
      text,
      isMod: true,
      isOwner: true,
      ts: Date.now(),
    };

    // как стример — только локально (панель + оверлеи, в чат платформы не уходит)
    if (platform === 'manual') {
      bus.emitEvent('chat', msg);
      return ok(res, { message: msg, sent: false, note: 'Локально: в чат платформы не отправлено' });
    }

    // реальная отправка в чат платформы
    let result = { ok: false, error: `Отправка в ${platform} не поддерживается` };
    if (platform === 'twitch') {
      result = await twitch.sendMessage(text, req.body.channel || state.config.twitch.channel);
    } else if (platform === 'vkplay') {
      vkplay.push({ user: msg.user, text, color: '#a970ff', badges: [] });
      result = { ok: true };
    } else if (platform === 'youtube') {
      result = await youtube.sendMessage(text);
    } else if (platform === 'kick') {
      result = await kick.sendMessage(text, req.body.channel || state.config.kick.channel);
    }

    // страховка: адаптер мог вернуть просто true/false
    if (result === true) result = { ok: true };
    if (result === false) result = { ok: false, error: `${platform}: отправка отклонена (нет подключения или прав)` };
    if (!result || !result.ok) throw new Error(result?.error || 'Не удалось отправить сообщение');

    // своё сообщение показать в панели и на оверлеях
    bus.emitEvent('chat', msg);
    ok(res, { message: msg, sent: true });
  }));

  app.post('/api/vkplay/chat', wrap(async (req, res) => {
    vkplay.push(req.body || {});
    ok(res);
  }));

  // ── донаты ───────────────────────────────────────────────────────────────
  app.post('/api/webhook/donation', wrap(async (req, res) => {
    const donation = donations.handleWebhook(req.body, req.headers);
    ok(res, { donation });
  }));

  // DonateX: проверка токена и тестовый донат через их API
  // ── Статистика донатов ────────────────────────────────────────────────────
  app.get('/api/donations/stats', wrap(async (req, res) => {
    ok(res, { stats: donations.summary() });
  }));

  app.get('/api/donatex/profile', wrap(async (req, res) => {
    const profile = await donations.donateXProfile();
    ok(res, { profile });
  }));

  app.post('/api/donatex/test', wrap(async (req, res) => {
    await donations.testDonateX(req.body || {});
    ok(res, { sent: true });
  }));

  app.post('/api/donation/test', wrap(async (req, res) => {
    const donation = donations.ingest({
      source: 'test',
      user: req.body.user || 'Тестер',
      amount: Number(req.body.amount) || 100,
      currency: 'RUB',
      message: req.body.message || 'Тестовый донат',
    });
    ok(res, { donation });
  }));

  // ── треки ────────────────────────────────────────────────────────────────
  /** Громкость музыки: ползунок в панели → сразу в OBS-плеер */
  app.put('/api/player/volume', wrap(async (req, res) => {
    const vol = Math.max(0, Math.min(100, Number(req.body?.volume)));
    const muted = Boolean(req.body?.muted);
    if (!Number.isFinite(vol)) throw new Error('Громкость должна быть числом 0..100');
    state.updateConfig({ tracks: { volume: vol, muted } });
    bus.emitEvent('volume', { volume: vol, muted });
    ok(res, { volume: vol, muted });
  }));

  /**
   * Самопроверка звука: генератор тишины + реальный файл.
   * Отвечает, слышно ли вообще, и подсказывает, где именно ломается.
   */
  app.get('/api/audio/check', wrap(async (req, res) => {
    const cur = player.current;
    const out = {
      играет_сейчас: cur ? { title: cur.title, источник: cur.providerLabel || cur.source } : null,
      громкость: state.config.tracks?.volume ?? 100,
      без_звука: Boolean(state.config.tracks?.muted),
      поток_есть: Boolean(cur?.streamUrl || cur?.embedUrl || cur?.audioUrl),
      тестовый_тон: '/api/audio/test-tone',
      подсказки: [],
    };
    if (!cur) out.подсказки.push('Сейчас ничего не играет — поставьте трек и проверьте снова');
    if (out.без_звука) out.подсказки.push('Включён режим «без звука» — снимите галочку у ползунка громкости');
    if ((state.config.tracks?.volume ?? 100) === 0) out.подсказки.push('Громкость на 0 — поднимите ползунок');
    if (cur && !out.поток_есть) out.подсказки.push('У трека нет потока — перезакажите трек');
    out.подсказки.push('Если в браузере звук есть, а в OBS нет — в OBS у источника должен быть включён звук и «Управление аудио»');
    out.подсказки.push('В OBS: правой кнопкой по источнику → «Взаимодействовать» → клик по плееру один раз');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, проверка: out });
  }));

  /** Короткий тон 440 Гц — проверить, доходит ли звук до OBS */
  app.get('/api/audio/test-tone', (req, res) => {
    const file = require('path').join(require('os').tmpdir(), 'streamhub-tone.wav');
    try {
      if (!fsLog.existsSync(file)) {
        // WAV 440 Гц, 2 секунды, 16 бит — пишем вручную, без внешних программ
        const sr = 44100, dur = 2, n = sr * dur;
        const buf = Buffer.alloc(44 + n * 2);
        buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
        buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
        buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28);
        buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
        buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
        for (let i = 0; i < n; i += 1) {
          const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / sr) * 8000);
          buf.writeInt16LE(v, 44 + i * 2);
        }
        fsLog.writeFileSync(file, buf);
      }
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(file);
    } catch (err) { fail(res, err, 500); }
  });

  app.get('/api/player/volume', (req, res) => ok(res, {
    volume: state.config.tracks?.volume ?? 100,
    muted: Boolean(state.config.tracks?.muted),
  }));

  app.get('/api/player', (req, res) => ok(res, { player: player.snapshot() }));

  /**
   * Понятные подсказки вместо технических ошибок.
   * Чаще всего трек не встаёт по четырём причинам — их и объясняем словами,
   * а не сообщением вида «No formats found».
   */
  function explainTrackFailure(err, query) {
    const msg = String(err?.message || '');
    if (err?.needsVkLogin) return msg; // уже написано по-человечески
    if (/yt-dlp не найден|нужен yt-dlp|Для поиска по названию/i.test(msg)) {
      return 'Чтобы искать треки по названию, нужен yt-dlp. Вкладка «Треки» → «Скачать yt-dlp» '
        + '(или вставьте прямую ссылку на YouTube).';
    }
    if (/not a bot|Sign in to confirm/i.test(msg)) {
      return 'YouTube просит подтвердить, что вы не робот. Настройки → «Вход в аккаунты» → '
        + '«Войти» у YouTube: программа передаст cookies поисковику.';
    }
    if (/403|Forbidden/i.test(msg)) {
      return 'Источник отклонил запрос (403). Обычно помогает вход в аккаунт этой платформы '
        + 'или другая ссылка.';
    }
    if (/Очередь заполнена/i.test(msg)) {
      return msg + ' Подождите, пока отыграет текущий трек, или нажмите «Пропустить».';
    }
    if (/длиннее лимита/i.test(msg)) return msg + ' Лимит меняется в настройках треков.';
    if (/Не нашли/i.test(msg)) {
      return msg + ' Попробуйте вписать «исполнитель — название» иначе или вставьте ссылку на YouTube.';
    }
    if (!/^https?:/i.test(String(query || ''))) {
      return `${msg}. Подсказка: можно вставить ссылку (YouTube, SoundCloud, ВК) или написать `
        + '«исполнитель — название».';
    }
    return msg;
  }

  app.post('/api/tracks', wrap(async (req, res) => {
    const { query, user } = req.body || {};
    if (!query) throw new Error('Укажите ссылку или название');
    try {
      const track = await player.request({
        query,
        user: user || 'стример',
        platform: 'manual',
        via: req.body.via || 'manual',
      });
      ok(res, { track, player: player.snapshot() });
    } catch (err) {
      const text = explainTrackFailure(err, query);
      // в журнал — исходный текст (для разбора), в панель — понятный
      logger.warn(`[tracks] не добавлен «${String(query).slice(0, 80)}»: ${err.message}`);
      const clean = new Error(text);
      clean.status = err.status;
      throw clean;
    }
  }));

  app.post('/api/tracks/next', (req, res) => { const t = player.queue; player.next(); ok(res, { player: player.snapshot(), was: t.length }); });
  app.post('/api/tracks/prev', (req, res) => { const track = player.prev(); ok(res, { player: player.snapshot(), track }); });
  app.post('/api/tracks/pause', (req, res) => { player.pause(req.body?.value); ok(res, { player: player.snapshot() }); });
  app.post('/api/tracks/seek', (req, res) => { player.seek(req.body?.seconds); ok(res, { player: player.snapshot() }); });
  app.post('/api/tracks/clear', (req, res) => { player.clear(); ok(res); });
  app.delete('/api/tracks/:id', (req, res) => { ok(res, { removed: player.remove(req.params.id) }); });
  app.post('/api/tracks/:id/move', (req, res) => { ok(res, { moved: player.move(req.params.id, req.body?.dir) }); });
  app.get('/api/tracks/history', (req, res) => ok(res, { history: player.history.slice(0, 50), all: state.tracksHistory.items.slice(0, 100) }));

  // раздача локальной музыки (папка из настроек) — браузер не умеет читать file://
  app.use('/media', (req, res, next) => {
    const folder = state.config.tracks.localFolder;
    if (!folder || !fs.existsSync(folder)) return fail(res, new Error('Локальная папка не настроена'), 404);
    express.static(folder, { fallthrough: false, dotfiles: 'deny' })(req, res, next);
  });

  // прокси-раздача прямого потока, полученного yt-dlp (решает CORS/смешанный контент)
  /**
   * Поток трека. ВАЖНО: не редирект, а ПРОКСИРОВАНИЕ через сервер.
   * Причина: googlevideo отдаёт 403, если запрос пришёл «не с того» источника —
   * а OBS и браузер шлют свой Referer/Origin. Через прокси запрос уходит
   * с нашими заголовками, и картинка со звуком доходят до плеера.
   * Поддерживает Range — значит перемотка работает.
   */
  /**
   * Что нашли для этого трека: есть ли картинка, какое качество и кодек.
   * Нужно, чтобы не угадывать, почему в OBS чёрный экран.
   */
  app.get('/api/tracks/:id/info', (req, res) => {
    const track = player.current?.id === req.params.id
      ? player.current
      : player.queue.find((t) => t.id === req.params.id);
    if (!track) return fail(res, new Error('Трек не найден'), 404);
    const checks = {
      прогрессивный_поток: Boolean(track.streamUrl),
      отдельная_видеодорожка: Boolean(track.videoUrl),
      звук_отдельно: Boolean(track.audioUrl),
      кодек: track.videoCodec || '—',
      высота: track.videoHeight ? `${track.videoHeight}p` : '—',
      источник: track.providerLabel || track.source,
      будет_картинка: Boolean(track.streamUrl) && track.progressiveFound !== false ? 'да' : 'нет',
    };
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, track: { id: track.id, title: track.title }, checks });
  });

  app.get('/api/tracks/:id/stream', async (req, res) => {
    const track = player.current?.id === req.params.id
      ? player.current
      : player.queue.find((t) => t.id === req.params.id);
    // Свой файл с диска — отдаём напрямую, прокси ему не нужен
    if (track?.streamUrl && String(track.streamUrl).startsWith('/')) {
      return res.redirect(302, track.streamUrl);
    }
    // ?part=video — только видеодорожка (если у трека нет прогрессивного формата),
    // ?part=audio — только звук. По умолчанию — прогрессивный поток (видео+звук).
    const part = String(req.query.part || '').toLowerCase();
    const url = part === 'video'
      ? (track?.videoUrl || track?.streamUrl)
      : part === 'audio'
        ? (track?.audioUrl || track?.streamUrl)
        : (track?.streamUrl || track?.audioUrl);
    if (!url) return fail(res, new Error('Нет прямого потока — нужен yt-dlp'), 404);

    try {
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        Accept: '*/*',
      };
      // у части источников (ВК Музыка) файл отдаётся только со «своим» Referer
      if (track?.streamHeaders && typeof track.streamHeaders === 'object') {
        Object.assign(headers, track.streamHeaders);
      }
      // googlevideo требует совпадения диапазона и не любит чужой Referer
      if (req.headers.range) headers.Range = req.headers.range;

      const upstream = await fetch(url, { headers, redirect: 'follow' });
      if (!upstream.ok && upstream.status !== 206) {
        res.status(upstream.status === 403 ? 502 : upstream.status);
        return res.json({
          ok: false,
          error: upstream.status === 403
            ? 'Источник отклонил запрос (403). Войдите в YouTube кнопкой «Войти» — yt-dlp возьмёт cookies'
            : `Источник ответил ${upstream.status}`,
        });
      }

      res.status(upstream.status === 206 ? 206 : 200);
      const upType = upstream.headers.get('content-type') || '';
      const isMp4 = /mp4|m4s|webm/i.test(upType);
      const fallback = part === 'video' ? 'video/mp4' : part === 'audio' ? 'audio/mp4' : 'video/mp4';
      res.setHeader('Content-Type', upType && !/octet-stream/i.test(upType) ? upType : fallback);
      if (isMp4) res.setHeader('Accept-Ranges', 'bytes');
      for (const h of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
        const v = upstream.headers.get(h);
        if (v) res.setHeader(h, v);
      }
      if (!upstream.headers.get('accept-ranges')) res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-store');

      /**
       * ВАЖНО: раньше здесь было `await upstream.arrayBuffer()` — весь трек
       * целиком загружался в оперативную память ПЕРЕД отправкой в OBS.
       * Для трёхминутного mp3 это десятки мегабайт на каждый запрос,
       * а OBS запрашивает файл заново при перемотке и после каждого
       * переподключения — программа могла съесть гигабайты памяти
       * и подтормаживать прямо в эфире.
       *
       * Теперь тело переливается потоком: память занята только буфером
       * одного куска, а звук начинает играть сразу, не дожидаясь
       * полной загрузки файла.
       */
      if (!upstream.body) { res.end(); return; }
      const { Readable } = require('stream');
      const stream = Readable.fromWeb(upstream.body);
      // клиент закрыл плеер/перемотал — не держим соединение с источником
      res.on('close', () => { try { stream.destroy(); } catch { /* ignore */ } });
      stream.on('error', (err) => {
        logger.warn(`[stream] ${track?.title || req.params.id}: ${err.message}`);
        if (!res.headersSent) fail(res, err, 502); else res.end();
      });
      stream.pipe(res);
    } catch (err) {
      if (!res.headersSent) fail(res, err, 502);
    }
  });

  /**
   * Установка yt-dlp одной кнопкой.
   * Windows — yt-dlp.exe в папку данных, Linux/macOS — бинарник рядом.
   * После установки путь прописывается в конфиг.
   */
  app.post('/api/ytdlp/install', wrap(async (req, res) => {
    const isWin = process.platform === 'win32';
    const { DATA_DIR } = require('./state');
    const dir = DATA_DIR;
    const target = path.join(dir, isWin ? 'yt-dlp.exe' : 'yt-dlp');
    const url = isWin
      ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
      : process.platform === 'darwin'
        ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos'
        : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';

    logger.info(`[yt-dlp] скачиваю ${url}`);
    const resp = await fetch(url, { redirect: 'follow' });
    if (!resp.ok) throw new Error(`Не удалось скачать yt-dlp (HTTP ${resp.status})`);
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length < 1024 * 1024) throw new Error('Файл слишком маленький — похоже, скачалась страница вместо программы');

    fs.writeFileSync(target, buf);
    if (!isWin) { try { fs.chmodSync(target, 0o755); } catch { /* ignore */ } }

    state.updateConfig({ tracks: { ytdlpPath: target } });
    // сбрасываем кэш определения, чтобы подхватилось сразу
    try { player.resolver.ytdlp = null; player.resolver.checked = false; } catch { /* ignore */ }

    logger.info(`[yt-dlp] установлен: ${target} (${Math.round(buf.length / 1024 / 1024)} МБ)`);
    ok(res, { path: target, size: buf.length });
  }));

  app.get('/api/tracks/detect', wrap(async (req, res) => {
    const ytdlp = await player.resolver.detectYtdlp();
    ok(res, { ytdlp: Boolean(ytdlp), path: ytdlp, localFolder: state.config.tracks.localFolder });
  }));

  // ── клипы ────────────────────────────────────────────────────────────────
  app.get('/api/clips', (req, res) => ok(res, { clips: clips.summary(), log: state.clips.items.slice(0, 100) }));

  app.post('/api/clips/play', wrap(async (req, res) => {
    const { url, user } = req.body || {};
    const parsed = ClipService.parse(url || '');
    if (!parsed) throw new Error('Не похоже на ссылку клипа');
    const record = await clips.play(parsed, { user: user || 'стример', platform: 'manual', via: 'manual' });
    ok(res, { clip: record, player: player.snapshot() });
  }));

  app.post('/api/clips/create', wrap(async (req, res) => {
    const record = await commands.orderClip({ user: req.body?.user || 'стример', platform: 'manual', payPoints: false });
    ok(res, { clip: record, player: player.snapshot() });
  }));

  /** Проверить токен донатов настоящим запросом к сервису */
  app.post('/api/donations/check', wrap(async (req, res) => {
    const platform = String(req.body?.platform || 'donatex').toLowerCase();
    const token = String(req.body?.token || '').trim();
    if (platform === 'donatex') {
      const r = await donations.checkDonateX(token);
      return ok(res, { platform, ...r });
    }
    throw new Error(`Проверка для ${platform} пока не поддерживается`);
  }));

  // ── баллы ────────────────────────────────────────────────────────────────
  app.get('/api/points', (req, res) => ok(res, { top: state.topPoints(50) }));
  app.post('/api/points', wrap(async (req, res) => {
    const { platform, user, amount } = req.body || {};
    if (!platform || !user) throw new Error('platform и user обязательны');
    const next = state.addPoints(platform, user, Number(amount) || 0);
    ok(res, { user, platform, points: next });
  }));

  // ── OAuth Twitch: вход по коду с НУЖНЫМИ правами ─────────────────────────
  let oauthState = null;
  const redirectUri = (port) => `http://localhost:${port}/api/twitch/callback`;

  /**
   * Права, которые реально нужны программе.
   * ВАЖНО: раньше запрашивался только channel:read:redemptions — читать награды
   * можно, а СОЗДАТЬ и ОТМЕТИТЬ выполненной нельзя (для этого нужно
   * channel:manage:redemptions). Из-за этого «Создать награду» падало с 403.
   */
  const TWITCH_SCOPES = [
    'chat:read', 'chat:edit', 'clips:edit',
    'channel:read:redemptions', 'channel:manage:redemptions',
  ].join(' ');

  app.get('/api/twitch/oauth-url', (req, res) => {
    const clientId = state.config.twitch.clientId;
    if (!clientId) return fail(res, new Error('Укажите clientId в настройках Twitch'));
    oauthState = crypto.randomBytes(8).toString('hex');
    const url = new URL('https://id.twitch.tv/oauth2/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri(state.config.port));
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', TWITCH_SCOPES);
    url.searchParams.set('state', oauthState);
    ok(res, { url: url.toString() });
  });

  /**
   * Вход «с наградами» одним нажатием.
   *
   * Почему нужен отдельный вход: окно «Войти» забирает cookie auth-token.
   * Для чата этого хватает, но награды он не даёт НИКОГДА — у cookie нет
   * scopes. Права на награды выдаёт только OAuth-приложение Twitch.
   *
   * Приложения через API создать нельзя, поэтому здесь два случая:
   *  • Client ID/Secret уже есть в настройках → возвращаем ссылку на согласие;
   *  • нет → 400 с точной инструкцией (redirect URL подставляем готовый).
   * Пользователю остаётся один раз вставить ID/Secret, дальше вход в один клик.
   */
  app.post('/api/twitch/authorize', wrap(async (req, res) => {
    const clientId = String(state.config.twitch.clientId || '').trim();
    const clientSecret = String(state.config.twitch.clientSecret || '').trim();
    if (!clientId || !clientSecret) {
      const err = new Error(
        'Для наград нужно OAuth-приложение Twitch (один раз). Откройте dev.twitch.tv/console/apps → '
        + 'Register Your Application, в поле OAuth Redirect URL вставьте '
        + `${redirectUri(state.config.port)} — затем скопируйте Client ID и Client Secret `
        + 'в Настройки → Twitch. После этого кнопка «Войти (награды)» работает в один клик.',
      );
      err.status = 400;
      err.needsApp = true;
      err.redirectUri = redirectUri(state.config.port);
      throw err;
    }

    oauthState = crypto.randomBytes(8).toString('hex');
    const url = new URL('https://id.twitch.tv/oauth2/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri(state.config.port));
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', TWITCH_SCOPES);
    url.searchParams.set('state', oauthState);
    ok(res, { url: url.toString(), scopes: TWITCH_SCOPES });
  }));

  app.get('/api/twitch/callback', wrap(async (req, res) => {
    const { code, state: st } = req.query;
    if (!code) return res.status(400).send('Нет code в ответе Twitch');
    if (oauthState && st !== oauthState) return res.status(400).send('Несовпадение state');
    const clientId = state.config.twitch.clientId;
    const clientSecret = state.config.twitch.clientSecret;
    if (!clientSecret) return res.status(400).send('Нужен clientSecret для обмена кода');
    const body = new URLSearchParams({
      client_id: clientId, client_secret: clientSecret, code, grant_type: 'authorization_code',
      redirect_uri: redirectUri(state.config.port),
    });
    const tokenRes = await fetch('https://id.twitch.tv/oauth2/token', { method: 'POST', body });
    const tokenJson = await tokenRes.json();
    if (!tokenJson.access_token) return res.status(400).send(`Twitch: ${tokenJson.message || 'токен не получен'}`);
    const meRes = await fetch('https://api.twitch.tv/helix/users', {
      headers: { 'Client-Id': clientId, Authorization: `Bearer ${tokenJson.access_token}` },
    });
    const me = (await meRes.json()).data?.[0];
    // scopes обязательны: по ним видно, что награды действительно разрешены
    const info = await twitch.validateToken(tokenJson.access_token).catch(() => null);
    state.saveTwitchAuth({
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token || '',
      clientId,
      userId: me?.id || '',
      login: me?.login || '',
      // срок жизни: по нему токен обновляется автоматически, а не «вдруг ломается»
      expiresAt: Date.now() + (Number(tokenJson.expires_in) || 0) * 1000,
      scopes: info?.scopes || [],
    });
    if (me?.login) state.updateConfig({ twitch: { channel: me.login } });
    twitch.stop(); twitch.start();
    logger.info(`[twitch] вход по OAuth: ${me?.login || '?'}, права: ${(info?.scopes || []).join(', ') || 'нет'}`);
    // закрываем окно и показываем результат в панели
    res.send(`<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;background:#0d0e13;color:#e8eaf2;padding:40px">
      <h2>Готово — вход в Twitch выполнен</h2>
      <p>Канал: <b>${me?.login || '?'}</b></p>
      <p>Права: ${(info?.scopes || []).join(', ') || 'нет'}</p>
      <p>Награды за баллы: <b style="color:${TwitchAdapter.hasRewardScopes(info?.scopes) ? '#8be86a' : '#ff5d6c'}">
      ${TwitchAdapter.hasRewardScopes(info?.scopes) ? 'разрешены' : 'НЕ разрешены'}</b></p>
      <p><a href="/" style="color:#a970ff">вернуться в панель</a></p>
      <script>setTimeout(()=>{try{window.close()}catch(e){}},1200)</script>`);
  }));

  // ── Полоска донатов ──────────────────────────────────────────────────────
  // ── Баллы канала Twitch → заказ трека без команд ─────────────────────────
  /** Создать награду «Заказать трек» в канале */
  app.post('/api/rewards/create', wrap(async (req, res) => {
    const reward = await rewards.createReward();
    ok(res, { reward });
  }));

  /** Список наград канала в Twitch (чтобы видеть, что уже есть) */
  app.get('/api/rewards', wrap(async (req, res) => {
    const list = await rewards.listRewards();
    // подсказываем по каждой награде, годится ли она для заказа без прав записи
    const decorated = list.map((r) => ({
      ...r,
      skipQueue: Boolean(r.should_redemptions_skip_request_queue),
      worksReadOnly: Boolean(r.should_redemptions_skip_request_queue && r.is_user_input_required),
      hint: !r.is_user_input_required
        ? 'Включите в кабинете Twitch «Требовать текст от зрителя» — иначе ссылку некуда вписать'
        : (!r.should_redemptions_skip_request_queue
          ? 'Включите «Skip Reward Requests Queue» — тогда заказ выполняется сам и права записи не нужны'
          : ''),
    }));
    ok(res, { rewards: decorated });
  }));

  /** Состояние модуля наград */
  app.get('/api/rewards/status', wrap(async (req, res) => {
    // права из сохранённого входа: панель должна знать заранее, можно ли
    // создавать награды, а не узнавать это по ошибке 403
    const auth = state.twitchAuth || {};
    let scopes = Array.isArray(auth.scopes) ? auth.scopes : [];
    if (!scopes.length && twitch.accessToken) {
      // старые установки: scopes не сохранялись — спросим у Twitch один раз
      const info = await twitch.validateToken(twitch.accessToken).catch(() => null);
      if (info?.ok) {
        scopes = info.scopes || [];
        state.saveTwitchAuth({ scopes });
      }
    }
    const scopesKnown = Boolean(twitch.accessToken);
    ok(res, {
      enabled: Boolean(state.config.twitchRewards?.enabled),
      running: Boolean(rewards.timer),
      rewardId: state.config.twitchRewards?.rewardId || null,
      rewardTitle: state.config.twitchRewards?.rewardTitle,
      skipQueue: state.config.twitchRewards?.skipQueue !== false,
      rewardAction: state.config.twitchRewards?.rewardAction || 'track',
      rewardCost: state.config.twitchRewards?.rewardCost,
      pollSeconds: state.config.twitchRewards?.pollSeconds,
      twitchReady: Boolean(twitch.accessToken && twitch.clientId),
      scopesKnown,
      scopes,
      rewardsReady: TwitchAdapter.hasRewardScopes(scopes),
      tokenExpiresAt: Number(auth.expiresAt) || 0,
      canRefresh: Boolean(auth.refreshToken),
    });
  }));

  /** Пошагово: где именно ломается создание награды */
  app.get('/api/rewards/diagnose', wrap(async (req, res) => {
    const steps = await twitch.diagnoseRewards();
    const own = state.twitchAuth || {};
    // если награда уже выбрана — проверим, что у неё включён ввод текста
    let выбранная = null;
    const rid = state.config.twitchRewards?.rewardId;
    if (rid) {
      try {
        const list = await twitch.listRewards();
        const r = list.find((x) => x.id === rid);
        if (r) {
          выбранная = {
            название: r.title,
            цена: r.cost,
            требует_текст: Boolean(r.is_user_input_required),
            включена: Boolean(r.is_enabled),
            подсказка: !r.is_user_input_required
              ? 'В кабинете Twitch включите «Требовать текст от зрителя» — иначе зритель не сможет вписать ссылку'
              : (!r.is_enabled ? 'Награда выключена в кабинете Twitch — включите её' : 'всё в порядке'),
          };
        } else {
          выбранная = { ошибка: 'награда с сохранённым id не найдена — выберите заново' };
        }
      } catch (e) { выбранная = { ошибка: e.message }; }
    }
    ok(res, {
      steps,
      канал_в_настройках: state.config.twitch?.channel || '(пусто)',
      канал_по_токену: own.login || '(неизвестен)',
      id_по_токену: own.userId || '(неизвестен)',
      // если не совпадает — почти наверняка в настройках опечатка
      канал_совпадает: own.login
        ? String(state.config.twitch?.channel || '').toLowerCase().replace(/^#/, '') === own.login.toLowerCase()
        : null,
      баллы_канала: 'начисляет Twitch, программа только списывает через награды',
      чат: {
        подключён: Boolean(twitch.connected),
        анонимно: Boolean(twitch.connected && !twitch.state?.twitchAuth?.accessToken),
      },
      свои_баллы: Boolean(state.config.points?.enabled),
      выбранная_награда: выбранная,
    });
  }));

  /**
   * Взять награду, которую стример создал САМ в кабинете Twitch.
   * Не важно, как она называется — запоминаем её id, и дальше работаем по нему.
   */
  app.post('/api/rewards/pick', wrap(async (req, res) => {
    const id = String(req.body?.id || '').trim();
    if (!id) throw new Error('Не передан id награды');
    const list = await twitch.listRewards();
    const found = list.find((r) => r.id === id);
    if (!found) throw new Error('Такой награды нет в канале — обновите список');

    state.updateConfig({
      twitchRewards: {
        enabled: true,
        rewardId: found.id,
        rewardTitle: found.title,
        rewardCost: Number(found.cost) || state.config.twitchRewards?.rewardCost || 1000,
      },
    });
    rewards.stop();
    rewards.start();

    res.json({
      ok: true,
      reward: found,
      // главное предупреждение: без «требовать текст» зритель не сможет вписать ссылку
      требует_текст: Boolean(found.is_user_input_required),
      включена: Boolean(found.is_enabled),
    });
  }));

  /**
   * «Баллы списываются сразу» — включить или выключить у выбранной награды.
   * Такую галочку (Skip Reward Requests Queue) Twitch даёт переключать только
   * приложению, которое награду создало, поэтому отказ объясняем словами.
   */
  app.post('/api/rewards/skip-queue', wrap(async (req, res) => {
    const value = req.body?.value !== false;
    const rid = String(req.body?.id || state.config.twitchRewards?.rewardId || '').trim();
    if (!rid) throw new Error('Сначала выберите награду: «Показать награды канала» → «Использовать»');
    const up = await twitch.setSkipQueue(rid, value);
    state.updateConfig({ twitchRewards: { skipQueue: value } });
    rewards.stop(); rewards.start();
    ok(res, {
      skipQueue: up.skipQueue,
      changed: up.changed,
      reward: up.reward,
      hint: value
        ? 'Теперь баллы списываются сразу, без подтверждения. Минус: если трек не встанет, баллы вернуть автоматически нельзя.'
        : 'Теперь заказы попадают в очередь подтверждений, и баллы можно вернуть автоматически. Минус: заказ не выполнится сам — нужно право channel:manage:redemptions.',
    });
  }));

  /** Есть ли права на награды (понятный текст вместо технической ошибки) */
  app.get('/api/rewards/check', wrap(async (req, res) => {
    const info = await twitch.checkRewardsAccess();
    ok(res, info);
  }));

  /** Перезапустить опрос наград (после входа в Twitch) */
  app.post('/api/rewards/restart', wrap(async (req, res) => {
    rewards.stop();
    rewards.start();
    ok(res, { running: Boolean(rewards.timer) });
  }));

  /**
   * «Проверка перед эфиром» — один запрос, один понятный список:
   * что готово, что нет и куда нажать. Сделано для того, чтобы узнавать
   * о проблемах ДО эфира, а не от зрителей в чате.
   */
  app.get('/api/preflight', wrap(async (req, res) => {
    // права на Twitch нужны для проверок клипов и наград
    let scopes = Array.isArray(state.twitchAuth?.scopes) ? state.twitchAuth.scopes : [];
    if (!scopes.length && twitch.accessToken) {
      const info = await twitch.validateToken(twitch.accessToken).catch(() => null);
      if (info?.ok) { scopes = info.scopes || []; state.saveTwitchAuth({ scopes }); }
    }
    const result = await preflight({
      state, twitch, youtube, kick, vkplay, donations, player, clips, scopes,
    });
    res.setHeader('Cache-Control', 'no-store');
    ok(res, result);
  }));

  app.get('/api/goal', wrap(async (req, res) => {
    ok(res, { goal: goal.snapshot(state, donations) });
  }));

  app.post('/api/goal', wrap(async (req, res) => {
    const b = req.body || {};
    const patch = {};
    for (const [k, v] of Object.entries(b)) {
      if (k === 'target' || k === 'customCurrent') patch[k] = Number(v) || 0;
      else if (k === 'height' || k === 'radius' || k === 'fontSize' || k === 'barHeight') {
        patch[k] = Math.max(0, Number(v) || 0);
      } else patch[k] = v;
    }
    state.updateConfig({ goal: patch });
    bus.emitEvent('goal', goal.snapshot(state, donations));
    ok(res, { goal: goal.snapshot(state, donations) });
  }));

  // быстрые кнопки «+1000 к собранному» / «сбросить»
  app.post('/api/goal/adjust', wrap(async (req, res) => {
    const delta = Number(req.body?.delta) || 0;
    const cur = goal.snapshot(state, donations);
    state.updateConfig({ goal: { mode: 'custom', customCurrent: Math.max(0, cur.current + delta) } });
    bus.emitEvent('goal', goal.snapshot(state, donations));
    ok(res, { goal: goal.snapshot(state, donations) });
  }));

  /**
   * Локальная музыка: отдаём файлы из папки треков.
   * Зритель кидает название — если файл есть в папке, он играет с диска:
   * без интернета, без блокировок, без yt-dlp.
   */
  app.get('/media/:name', (req, res) => {
    const folder = state.config.tracks?.localFolder;
    if (!folder || !fs.existsSync(folder)) return fail(res, new Error('Папка музыки не задана'), 404);
    const safe = path.basename(decodeURIComponent(req.params.name));
    const full = path.join(folder, safe);
    if (!full.startsWith(path.resolve(folder))) return fail(res, new Error('Недопустимый путь'), 403);
    if (!fs.existsSync(full)) return fail(res, new Error('Файл не найден'), 404);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Accept-Ranges', 'bytes');
    res.sendFile(path.resolve(full));
  });

  // ── Логи и диагностика (для отправки разработчику) ──────────────────────
  /** Последние строки журнала — видно прямо в браузере */
  app.get('/api/logs', (req, res) => {
    const n = Math.min(2000, Number(req.query.lines) || 300);
    let text = '';
    try {
      if (fsLog.existsSync(LOG_FILE)) {
        text = fsLog.readFileSync(LOG_FILE, 'utf8').split('\n').slice(-n).join('\n');
      }
    } catch (e) { text = `не удалось прочитать журнал: ${e.message}`; }
    ok(res, { file: LOG_FILE, lines: text || 'журнал пока пуст' });
  });

  /** Скачать журнал файлом */
  app.get('/api/logs/download', (req, res) => {
    if (!fsLog.existsSync(LOG_FILE)) return res.status(404).send('журнал пока пуст');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="stream-hub-log.txt"');
    res.sendFile(path.resolve(LOG_FILE));
  });

  /**
   * Диагностика: что установлено и как настроено — БЕЗ токенов и паролей.
   * Это то, что нужно прислать, если что-то не работает.
   */
  app.get('/api/diagnostics', wrap(async (req, res) => {
    const c = state.config;
    const ytdlpPath = await player.resolver.detectYtdlp();
    const d = {
      версия: require('../package.json').version,
      система: `${process.platform} ${process.arch} · Node ${process.versions.node}`,
      время: new Date().toISOString(),
      файлы_данных: require('./state').DATA_DIR,
      // раньше здесь всегда было «установлен: true» (ошибка в выражении) —
      // теперь честно проверяем и показываем найденный путь
      ytdlp: { установлен: Boolean(ytdlpPath), путь: ytdlpPath || c.tracks?.ytdlpPath || 'не найден' },
      входы: {
        // токен Twitch лежит в twitch-auth.json / twitch.userOauth, а не в config.twitch.accessToken
        twitch: Boolean(state.twitchAuth?.accessToken || c.twitch?.userOauth || c.twitch?.oauth),
        youtube: Boolean(c.youtube?.cookie),
        yandex: Boolean(c.yandex?.cookie),
        kick: Boolean(c.kick?.sessionToken || c.kick?.cookie),
        vkplay: Boolean(c.vkplay?.cookie || c.vkplay?.token || c.vkplay?.wsUrl),
        // вход во «ВКонтакте» — нужен для названий треков по ссылке vk.com/audio…
        vk: Boolean(c.vk?.remixsid || c.vk?.remixnsid || c.vk?.remixdsid),
        // ключи в конфиге — camelCase (donationAlerts / donatePay / donateX),
        // раньше писались в нижнем регистре и всегда давали false
        donationalerts: Boolean(c.donations?.donationAlerts?.token),
        donatex: Boolean(c.donations?.donateX?.token),
        donatepay: Boolean(c.donations?.donatePay?.token),
      },
      настройки: {
        платформы_музыки: {
          youtube: c.tracks?.allowYoutube, spotify: c.tracks?.allowSpotify,
          яндекс: c.tracks?.allowYandex, вк: c.tracks?.allowVk,
        },
        награды_twitch: {
          включено: c.twitchRewards?.enabled,
          цена: c.twitchRewards?.rewardCost,
          награда_создана: Boolean(c.twitchRewards?.rewardId),
        },
        клипы_twitch: 'отключены',
        макс_качество: c.tracks?.maxVideoHeight,
      },
      очередь: {
        // player живёт в TrackQueue, а не в state — раньше здесь всегда был null/0
        играет: player.current?.title || null,
        всего: player.queue?.length || 0,
      },
      ошибки_в_журнале: (() => {
        try {
          if (!fsLog.existsSync(LOG_FILE)) return 0;
          return (fsLog.readFileSync(LOG_FILE, 'utf8').match(/ ERROR /g) || []).length;
        } catch { return -1; }
      })(),
    };
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, diagnostics: d });
  }));

  app.get('/api/health', (req, res) => ok(res, { uptime: process.uptime(), demo }));

  // ── 404 для API ──────────────────────────────────────────────────────────
  app.use('/api', (req, res) => fail(res, new Error('Не найдено'), 404));

  const server = http.createServer(app);
  const ws = attachWebSocket(server, bus);

  const start = () => new Promise((resolve) => {
    server.listen(state.config.port, '0.0.0.0', () => {
      logger.info(`[http] http://localhost:${state.config.port}`);
      live();
      resolve(server);
    });
  });

  const stop = () => {
    twitch.stop(); youtube.stop(); kick.stop(); vkplay.stop(); donations.stop(); rewards.stop();
    ws.close();
    server.close();
  };

  return { app, server, start, stop, bus, state, player, clips, commands, donations, rewards, LOG_FILE, adapters: { twitch, youtube, kick, vkplay }, logger };
}

/** Запуск ядра без Electron: используется из `node src/server.js` и standalone.js. */
function runCli({ demo = false } = {}) {
  const core = createApp({ demo });

  core.start().catch((err) => {
    logger.error(`Старт не удался: ${err.message}`);
    process.exit(1);
  });

  const shutdown = () => {
    logger.info('Остановка…');
    try { core.stop(); } catch { /* ignore */ }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('unhandledRejection', (err) => logger.error(`unhandled: ${err?.message || err}`));
  return core;
}

module.exports = { createApp, runCli, logger };

/**
 * `npm run server` (= `node src/server.js`) раньше НЕ запускал сервер:
 * файл только экспортировал createApp, и команда молча завершалась.
 * Теперь запуск есть; при `require('./src/server')` (Electron) — тишина.
 */
if (require.main === module) {
  runCli({ demo: process.argv.includes('--demo') });
}
