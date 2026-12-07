'use strict';
/**
 * Очередь треков и состояние плеера.
 * Само воспроизведение живёт в браузер-источнике OBS (/overlay/player),
 * а сервер хранит авторитетное состояние: что играет, с какого момента, что дальше.
 */
const crypto = require('crypto');
const { Resolver } = require('./resolver');

class TrackQueue {
  constructor(bus, state, logger) {
    this.bus = bus;
    this.state = state;
    this.logger = logger;
    this.resolver = new Resolver(state, logger);
    this.queue = [];
    this.current = null;
    this.startedAt = null;
    this.paused = false;
    this.pausedAt = null;
    this.history = [];
    this._nextId = 1;
  }

  snapshot() {
    return {
      queue: this.queue,
      current: this.current,
      startedAt: this.startedAt,
      paused: this.paused,
      elapsed: this.elapsed(),
      history: this.history.slice(0, 20),
    };
  }

  elapsed() {
    if (!this.current || !this.startedAt) return 0;
    const end = this.paused ? this.pausedAt : Date.now();
    return Math.max(0, Math.round((end - this.startedAt) / 1000));
  }

  push(track) {
    this.queue.push(track);
    this.maybeStart();
    this.broadcast();
    return track;
  }

  /** Если ничего не играет и включён автоплей — сразу стартуем первый трек */
  maybeStart() {
    if (this.current || !this.state.config.tracks.autoPlay) return false;
    if (!this.queue.length) return false;
    const track = this.queue.shift();
    this.current = track;
    this.startedAt = Date.now();
    this.paused = false;
    this.pausedAt = null;
    this.bus.emitEvent('track-started', track);
    return true;
  }

  broadcast() {
    this.bus.overlayState = { current: this.current, queue: this.queue, startedAt: this.startedAt, paused: this.paused };
    this.bus.emitEvent('player', this.snapshot());
  }

  async request({ query, user, platform, via = 'manual', points = 0, asClip = false }) {
    const cfg = this.state.config.tracks;
    if (this.queue.length >= cfg.maxQueue) throw new Error(`Очередь заполнена (${cfg.maxQueue})`);
    const info = await this.resolver.resolve(query);
    const track = {
      id: `t${this._nextId++}-${crypto.randomBytes(2).toString('hex')}`,
      title: info.title,
      artist: info.artist || null,
      duration: info.duration,
      thumb: info.thumb,
      url: info.url,
      streamUrl: info.streamUrl || null,
      playUrl: info.playUrl || null,
      embedUrl: info.embedUrl || null,
      source: info.source,
      kind: info.kind,
      note: info.note || null,
      requestedBy: user || 'стример',
      platform: platform || 'manual',
      via,
      price: points,
      // музыкальный клип — трек заказан командой !clip: играем с картинкой
      asClip: Boolean(asClip),
      isClip: Boolean(asClip),
      hasVideo: Boolean(info.hasVideo),
      videoUrl: info.videoUrl || null,
      videoCodec: info.videoCodec || null,
      videoHeight: info.videoHeight || null,
      progressiveFound: Boolean(info.progressiveFound),
      provider: info.source || info.kind || 'unknown',
      providerLabel: { youtube: 'YouTube', yandex: 'Яндекс.Музыка', spotify: 'Spotify', vk: 'ВК Музыка', soundcloud: 'SoundCloud', local: 'свой файл', file: 'свой файл' }[info.source] || info.source || 'источник',
      audioUrl: info.audioUrl || null,
      // ВК проверяет Referer у файлов — прокси подставит его при раздаче
      streamHeaders: info.streamHeaders || null,
      createdAt: Date.now(),
    };
    this.push(track);
    this.state.addTrackHistory(track);
    this.logger.info(`[tracks] + ${track.title} (${track.source}) от ${track.requestedBy} [${via}]`);
    this.bus.emitEvent('track-added', track);
    return track;
  }

  async next() {
    const cfg = this.state.config.tracks;
    if (this.current) {
      this.history.unshift({ ...this.current, finishedAt: Date.now(), elapsed: this.elapsed() });
      this.history = this.history.slice(0, 50);
    }
    const track = this.queue.shift() || null;
    this.current = track;
    this.startedAt = track ? Date.now() : null;
    this.paused = false;
    this.pausedAt = null;
    this.broadcast();
    if (track) this.bus.emitEvent('track-started', track);
    if (!track && cfg.autoPlay) this.bus.emitEvent('track-idle', {});
    return track;
  }

  /** Вернуться к предыдущему треку (из истории). Текущий возвращается в начало очереди. */
  prev() {
    if (!this.history.length) return null;
    const last = this.history.shift();
    if (this.current) {
      // отыгранный текущий — назад в очередь первым, чтобы не потерялся
      this.queue.unshift({ ...this.current, finishedAt: undefined, elapsed: undefined });
    }
    const track = { ...last };
    delete track.finishedAt;
    delete track.elapsed;
    this.current = track;
    this.startedAt = Date.now();
    this.paused = false;
    this.pausedAt = null;
    this.broadcast();
    this.bus.emitEvent('track-started', track);
    return track;
  }

  remove(id) {
    const idx = this.queue.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    const [removed] = this.queue.splice(idx, 1);
    this.bus.emitEvent('track-removed', removed);
    this.broadcast();
    return true;
  }

  clear() {
    this.queue = [];
    this.broadcast();
  }

  move(id, dir) {
    const idx = this.queue.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    const to = idx + (dir === 'up' ? -1 : 1);
    if (to < 0 || to >= this.queue.length) return false;
    [this.queue[idx], this.queue[to]] = [this.queue[to], this.queue[idx]];
    this.broadcast();
    return true;
  }

  pause(value = !this.paused) {
    if (!this.current) return;
    if (value && !this.paused) { this.paused = true; this.pausedAt = Date.now(); }
    if (!value && this.paused) {
      this.startedAt += Date.now() - this.pausedAt;
      this.paused = false;
      this.pausedAt = null;
    }
    this.broadcast();
  }

  /** Сдвиг времени (перемотка) */
  seek(seconds) {
    if (!this.current) return;
    this.startedAt = Date.now() - Math.max(0, Number(seconds) || 0) * 1000;
    this.broadcast();
  }

  /** Клиент-плеер сообщил, что трек закончился */
  onEnded(trackId) {
    if (this.current?.id === trackId) this.next();
  }

  /** Ближайший трек по названию/номеру — для команд чата */
  findByQuery(q) {
    const needle = String(q || '').toLowerCase().trim();
    if (!needle) return this.current;
    const byNumber = Number(needle);
    if (Number.isInteger(byNumber) && byNumber > 0) return this.queue[byNumber - 1] || null;
    return this.queue.find((t) => `${t.artist || ''} ${t.title}`.toLowerCase().includes(needle)) || null;
  }
}

module.exports = { TrackQueue };
