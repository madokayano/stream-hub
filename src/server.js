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

const logger = {
  info: (m) => console.log(`[${new Date().toLocaleTimeString()}] ${m}`),
  warn: (m) => console.warn(`[${new Date().toLocaleTimeString()}] ⚠ ${m}`),
  error: (m) => console.error(`[${new Date().toLocaleTimeString()}] ✖ ${m}`),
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
  const lines = ['привет всем!', 'что за трек играет?', '!баллы', '!sr https://youtu.be/dQw4w9WgXcQ', 'го клип', '!queue', 'залетел на стрим'];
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
    config: (() => {
      // токены наружу не отдаём: интерфейсу достаточно флагов в adapters
      const c = JSON.parse(JSON.stringify(state.config));
      if (c.twitch) { c.twitch.oauth = ''; c.twitch.userOauth = ''; c.twitch.clientSecret = ''; }
      if (c.youtube) c.youtube.cookie = '';
      if (c.kick) { c.kick.sessionToken = ''; c.kick.xsrf = ''; }
      if (c.donations) {
        for (const k of ['donationAlerts', 'donatePay', 'donateX']) {
          if (c.donations[k]?.token) c.donations[k].token = '•••';
        }
      }
      return c;
    })(),
    player: player.snapshot(),
    clips: clips.summary(),
    pointsTop: state.topPoints(10),
    donations: donations.totals,
    adapters: {
      twitch: { connected: twitch.connected, hasToken: Boolean(twitch.accessToken) },
      youtube: { connected: youtube.connected, loggedIn: Boolean(state.config.youtube.cookie), liveId: state.config.youtube.liveId },
      kick: { connected: kick.connected, loggedIn: Boolean(state.config.kick.sessionToken) },
      vkplay: { connected: vkplay.connected },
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
    state.updateConfig(req.body || {});
    ok(res, { config: state.config });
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
      });
    }

    state.updateConfig(patch);
    twitch.stop(); twitch.start();
    setTimeout(() => { try { twitch.start(); } catch {} }, 600);

    ok(res, {
      login: info.login,
      userId: info.userId,
      scopes: info.scopes,
      role,
      channel: state.config.twitch.channel,
      username: state.config.twitch.username,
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

    const known = ['twitch', 'kick', 'youtube', 'vkplay', 'donationalerts', 'donatex', 'donatepay'];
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

    if (platform === 'donationalerts') {
      if (!token) throw new Error('Не получили токен DonationAlerts из окна входа');
      state.updateConfig({ donations: { donationAlerts: { enabled: true, token } } });
      donations.stop(); donations.start();
      return ok(res, { platform });
    }

    if (platform === 'donatex') {
      if (!token) throw new Error('Не получили токен DonateX из окна входа');
      state.updateConfig({ donations: { donateX: { enabled: true, token } } });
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
      state.saveTwitchAuth({ accessToken: '', clientId: '', userId: '' });
      twitch.stop();
    } else if (p === 'kick') {
      state.updateConfig({ kick: { sessionToken: '', xsrf: '' } });
      kick.stop();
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
    twitch.stop(); youtube.stop(); kick.stop(); vkplay.stop(); donations.stop();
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
  app.get('/api/player', (req, res) => ok(res, { player: player.snapshot() }));

  app.post('/api/tracks', wrap(async (req, res) => {
    const { query, user } = req.body || {};
    if (!query) throw new Error('Укажите ссылку или название');
    const track = await player.request({
      query,
      user: user || 'стример',
      platform: 'manual',
      via: req.body.via || 'manual',
    });
    ok(res, { track, player: player.snapshot() });
  }));

  app.post('/api/tracks/next', (req, res) => { const t = player.queue; player.next(); ok(res, { player: player.snapshot(), was: t.length }); });
  app.post('/api/tracks/prev', (req, res) => { ok(res, { player: player.snapshot() }); });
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
  app.get('/api/tracks/:id/stream', (req, res) => {
    const track = player.current?.id === req.params.id ? player.current : player.queue.find((t) => t.id === req.params.id);
    if (!track?.streamUrl) return fail(res, new Error('Нет прямого потока'), 404);
    res.redirect(302, track.streamUrl);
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

  // ── баллы ────────────────────────────────────────────────────────────────
  app.get('/api/points', (req, res) => ok(res, { top: state.topPoints(50) }));
  app.post('/api/points', wrap(async (req, res) => {
    const { platform, user, amount } = req.body || {};
    if (!platform || !user) throw new Error('platform и user обязательны');
    const next = state.addPoints(platform, user, Number(amount) || 0);
    ok(res, { user, platform, points: next });
  }));

  // ── OAuth Twitch (PKCE-free public client flow, implicit для простоты) ────
  let oauthState = null;
  const redirectUri = (port) => `http://localhost:${port}/api/twitch/callback`;

  app.get('/api/twitch/oauth-url', (req, res) => {
    const clientId = state.config.twitch.clientId;
    if (!clientId) return fail(res, new Error('Укажите clientId в настройках Twitch'));
    oauthState = crypto.randomBytes(8).toString('hex');
    const url = new URL('https://id.twitch.tv/oauth2/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri(state.config.port));
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'chat:read chat:edit clips:edit channel:read:redemptions');
    url.searchParams.set('state', oauthState);
    ok(res, { url: url.toString() });
  });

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
    state.saveTwitchAuth({
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token,
      clientId,
      userId: me?.id || '',
      login: me?.login || '',
    });
    if (me?.display_name) state.updateConfig({ twitch: { channel: me.login } });
    twitch.stop(); twitch.start();
    res.redirect('/?twitch=ok');
  }));

  // ── Полоска донатов ──────────────────────────────────────────────────────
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
    twitch.stop(); youtube.stop(); kick.stop(); vkplay.stop(); donations.stop();
    ws.close();
    server.close();
  };

  return { app, server, start, stop, bus, state, player, clips, commands, donations, adapters: { twitch, youtube, kick, vkplay }, logger };
}

module.exports = { createApp, logger };
