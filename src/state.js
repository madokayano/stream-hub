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
    oauth: '',        // токен бота (может писать в чат)
    userOauth: '',    // токен владельца канала (для клипов и наград)
    clientId: '',
    clientSecret: '',
  },
  youtube: { enabled: true, liveId: '' },
  kick: { enabled: false, channel: '' },
  trovo: { enabled: false, channelId: '', pusherKey: '' },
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
    enabled: true,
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
    allowFiles: true,
    allowOther: true,
  },
  clips: {
    autoCreate: true,
    fromDonation: true,
    interrupt: true,
    cooldownSec: 120,
    logLimit: 200,
    embedWhitelist: true,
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
