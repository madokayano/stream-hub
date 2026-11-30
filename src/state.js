'use strict';
/**
 * Хранилище состояния: конфиг, баллы, лог клипов, история треков.
 * Всё лежит в JSON-файлах в папке data/ (в Electron — в userData).
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.STREAMHUB_DATA
  ? path.resolve(process.env.STREAMHUB_DATA)
  : path.join(__dirname, '..', 'data');

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  ensureDir();
  const tmp = path.join(DATA_DIR, file + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, path.join(DATA_DIR, file));
}

const DEFAULT_CONFIG = {
  port: 4555,
  twitch: {
    enabled: true,
    channel: '',
    username: '',
    // токены сюда попадают ТОЛЬКО через кнопку «Войти» (окно входа),
    // в интерфейсе полей для них больше нет
    oauth: '',        // бот: может писать в чат
    userOauth: '',    // владелец канала: клипы и награды
    clientId: '',
    clientSecret: '',
  },
  youtube: { enabled: true, liveId: '', cookie: '' },
  yandex: { cookie: '', login: '' },   // вход в Яндекс.Музыку (нужен для прямого чтения)
  /**
   * Вход во «ВКонтакте». Нужен, чтобы по ссылке вида
   * vk.com/audio-123_456 узнать НАЗВАНИЕ трека: в самой ссылке только номер.
   * p — кука домена login.vk.ru, remixsid — домена vk.ru; без обеих ВК
   * не выдаёт токен.
   */
  vk: { cookie: '', p: '', remixsid: '', remixnsid: '', remixdsid: '', login: '', userId: '' },
  kick: { enabled: false, channel: '', sessionToken: '', xsrf: '' },
  vkplay: { enabled: false, channelUrl: '', wsUrl: '', note: 'Официального chat-API нет — используйте вебхук/custom-адаптер' },
  donations: {
    donationAlerts: { enabled: false, token: '' },
    donatePay: { enabled: false, token: '' },
    donateX: {
      enabled: false,
      token: '',
      baseUrl: 'https://donatex.gg/api',
      hubUrl: 'https://donatex.gg/api/public-donations-hub',
    },
    webhookSecret: '',
    pollSeconds: 20,
  },
  points: {
    /**
     * Внутренние баллы Stream Hub ВЫКЛЮЧЕНЫ по умолчанию.
     * Заказ трека идёт через баллы канала Twitch (награды), а свои баллы
     * только путали: их никто не начисляет, кроме самой программы.
     */
    enabled: false,
    perMessage: 1,
    cooldownSec: 60,
    currencyName: 'баллы',
    trackPrice: 100,
    clipPrice: 150,
    commandPoints: '!баллы',
    commandTop: '!топ',
    commandTrack: '!sr',
    commandClip: '!clip',
    commandSkip: '!skip',
    commandQueue: '!queue',
  },
  tracks: {
    maxQueue: 30,
    autoPlay: true,
    maxDurationSec: 900,
    ytdlpPath: '',
    localFolder: '',
    allowYoutube: true,
    allowSoundcloud: true,
    allowSpotify: true,
    allowYandex: true,
    allowVk: true,
    allowFiles: true,
    allowOther: true,
    maxVideoHeight: 720,
    /**
     * Как показывать видеоклипы YouTube:
     *  'embed'  — встройка YouTube (как у Trula): лучшее качество, без yt-dlp и без входа
     *  'stream' — поток через наш сервер: работает, даже если встройка не грузится
     */
    videoMode: 'embed',
    /** Громкость музыки 0..100 — применяется и к OBS-плееру, и к встройке */
    volume: 100,
    muted: false,
  },
  /**
   * Клипы: только МУЗЫКАЛЬНЫЕ (видео/аудио из доната или ссылки).
   * Клипы Twitch больше не создаются — это отключено.
   */
  musicClips: {
    enabled: true,
    fromDonation: true,
    fromLink: true,
    maxDurationSec: 600,
    autoplay: true,
  },
  /**
   * Клипы. Раньше здесь стояло autoCreate: false, а в сохранённом config.json
   * (и в панели) было true — поэтому кнопка «Сделать клип» и команда !clip
   * на чистой установке падали с «Авто-создание клипов выключено».
   * По умолчанию включено — это то, что ожидается от панели.
   */
  clips: {
    autoCreate: true,
    fromDonation: true,
    interrupt: true,
    cooldownSec: 0,
    logLimit: 200,
    embedWhitelist: true,
  },
  twitchRewards: {
    enabled: true,
    rewardTitle: 'Заказать трек',
    rewardCost: 1000,
    rewardId: '',
    pollSeconds: 12,
    /**
     * «Баллы списываются сразу» — это галочка «Skip Reward Requests Queue»
     * (выполнять заказ сразу, не спрашивая подтверждения). Включать/выключать
     * её можно прямо из программы, но:
     *  • включить можно только с правом channel:manage:redemptions;
     *  • без этого права баллы не вернуть автоматически, если трек не встал.
     */
    skipQueue: true,
    /** Предупреждение о невозвратных баллах показывать только один раз */
    skipQueueWarned: false,
    /** Куда ставить трек за баллы, если у награды несколько действий (пунктов) */
    rewardAction: 'track',
  },
  goal: {
    enabled: true,
    title: 'Цель стрима',
    mode: 'today',
    target: 5000,
    customCurrent: 0,
    accent: '#a970ff',
    accent2: '#ff4fa3',
    bg: 'rgba(13, 14, 19, 0.78)',
    trackBg: 'rgba(20, 22, 30, 0.62)',           // «пустая» часть полоски
    showGhost: true,                              // подсказка градиентом даже при 0 %
    ghostOpacity: 0.3,
    showKnob: true,                               // маркер на конце заливки
    trackBorder: true,                            // тонкая обводка полоски
    trackBorderColor: 'rgba(255, 255, 255, 0.16)',
    border: 'rgba(255, 255, 255, 0.14)',
    textColor: '#ffffff',
    mutedColor: 'rgba(255, 255, 255, 0.66)',
    height: 34,
    radius: 999,
    fontSize: 15,
    fontFamily: 'Inter, Segoe UI, system-ui, sans-serif',
    barHeight: 14,
    showPercent: true,
    showTarget: true,
    labelMode: 'both',
    showTitle: true,
    showTop: false,
    animate: true,
    glow: true,
    stripes: false,
    celebrate: true,
    currency: '₽',
  },
  alerts: {
    donationMinAmount: 1,
    durationSec: 9,
    clipDurationSec: 30,
    sound: true,
  },
  overlay: {
    chatTheme: 'dark',
    chatMaxMessages: 40,
    accent: '#a970ff',
  },
};

function deepMerge(base, patch) {
  if (Array.isArray(patch) || typeof patch !== 'object' || patch === null) return patch;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = k in base ? deepMerge(base[k], v) : v;
  }
  return out;
}

class State {
  constructor() {
    ensureDir();
    this.config = deepMerge(DEFAULT_CONFIG, readJson('config.json', {}));
    this.points = readJson('points.json', { balances: {}, history: [] });
    this.clips = readJson('clips.json', { items: [] });
    this.tracksHistory = readJson('tracks.json', { items: [] });
    this.twitchAuth = readJson('twitch-auth.json', {});
    this._pointsDirty = false;
  }

  saveConfig() {
    writeJson('config.json', this.config);
  }

  updateConfig(patch) {
    this.config = deepMerge(this.config, patch);
    this.saveConfig();
    return this.config;
  }

  // ── баллы ────────────────────────────────────────────────────────────────
  balanceKey(platform, user) {
    return `${platform}:${String(user).toLowerCase()}`;
  }

  getPoints(platform, user) {
    return this.points.balances[this.balanceKey(platform, user)] || 0;
  }

  addPoints(platform, user, amount) {
    const key = this.balanceKey(platform, user);
    const next = Math.max(0, (this.points.balances[key] || 0) + amount);
    this.points.balances[key] = next;
    this.points.history.push({ key, amount, ts: Date.now() });
    if (this.points.history.length > 5000) this.points.history = this.points.history.slice(-5000);
    writeJson('points.json', this.points);
    return next;
  }

  topPoints(limit = 10) {
    return Object.entries(this.points.balances)
      .map(([key, points]) => {
        const [platform, ...rest] = key.split(':');
        return { platform, user: rest.join(':'), points };
      })
      .sort((a, b) => b.points - a.points)
      .slice(0, limit);
  }

  // ── клипы ────────────────────────────────────────────────────────────────
  addClip(clip) {
    this.clips.items.unshift(clip);
    this.clips.items = this.clips.items.slice(0, Math.max(10, this.config.clips.logLimit));
    writeJson('clips.json', this.clips);
    return clip;
  }

  // ── история треков ───────────────────────────────────────────────────────
  addTrackHistory(track) {
    this.tracksHistory.items.unshift(track);
    this.tracksHistory.items = this.tracksHistory.items.slice(0, 500);
    writeJson('tracks.json', this.tracksHistory);
  }

  // ── OAuth Twitch ─────────────────────────────────────────────────────────
  saveTwitchAuth(auth) {
    this.twitchAuth = { ...this.twitchAuth, ...auth };
    writeJson('twitch-auth.json', this.twitchAuth);
  }
}

module.exports = { State, DATA_DIR, DEFAULT_CONFIG };
