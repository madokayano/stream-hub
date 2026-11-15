'use strict';
/**
 * Донаты: DonationAlerts (socket.io), DonatePay (polling), универсальный вебхук,
 * демо-режим. Все источники приводятся к одному событию:
 * {id, source, user, amount, currency, message, ts}
 */
const crypto = require('crypto');

class DonationHub {
  constructor(bus, state, logger) {
    this.bus = bus;
    this.state = state;
    this.logger = logger;
    this.da = null;
    this.dx = null;
    this.dxSeen = new Set();
    this.pollTimer = null;
    this.lastDonatePayId = null;
    this.demoTimer = null;
    this.totals = { total: 0, bySource: {}, today: 0, dayKey: this.dayKey() };
  }

  dayKey() {
    return new Date().toISOString().slice(0, 10);
  }

  cfg() {
    return this.state.config.donations || {};
  }

  start(demo = false) {
    this.startDonationAlerts();
    this.startDonatePay();
    this.startDonateX();
    if (demo) this.startDemo();
  }

  stop() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.demoTimer) clearInterval(this.demoTimer);
    if (this.da) { try { this.da.disconnect(); } catch { /* ignore */ } this.da = null; }
    if (this.dx) { try { this.dx.stop(); } catch { /* ignore */ } this.dx = null; }
  }

  /** Единая точка входа для всех источников */
  ingest(raw) {
    const donation = {
      id: raw.id || crypto.randomUUID(),
      source: raw.source || 'unknown',
      platform: raw.platform || raw.source || 'unknown',
      user: raw.user || 'аноним',
      amount: Number(raw.amount) || 0,
      currency: raw.currency || 'RUB',
      message: raw.message || '',
      ts: raw.ts || Date.now(),
      raw,
    };
    if (donation.amount < (this.state.config.alerts.donationMinAmount ?? 1)) {
      this.logger.info(`[donate] пропуск мелкого доната ${donation.amount} ${donation.currency}`);
    }

    const dayKey = this.dayKey();
    if (dayKey !== this.totals.dayKey) { this.totals.dayKey = dayKey; this.totals.today = 0; }
    if (donation.currency === 'RUB' || donation.currency === '₽') {
      this.totals.total += donation.amount;
      this.totals.today += donation.amount;
    }
    this.totals.bySource[donation.source] = (this.totals.bySource[donation.source] || 0) + 1;

    this.bus.emitEvent('donation', donation);
    this.bus.emitEvent('donation-total', this.totals);
    this.logger.info(`[donate] ${donation.source}: ${donation.user} — ${donation.amount} ${donation.currency}`);
    return donation;
  }

  // ── DonationAlerts ────────────────────────────────────────────────────────
  startDonationAlerts() {
    const cfg = this.cfg().donationAlerts || {};
    const token = String(cfg.token || '').trim();
    if (!cfg.enabled || !token) {
      this.status('donationalerts', 'idle', token ? 'DA выключен' : 'Не указан токен DA');
      return;
    }
    let io;
    try { io = require('socket.io-client'); } catch {
      this.status('donationalerts', 'error', 'Не установлен socket.io-client');
      return;
    }
    try {
      this.da = io('wss://socket.donationalerts.ru:443', {
        transports: ['websocket'],
        reconnection: true,
        reconnectionDelay: 5000,
      });
      this.da.on('connect', () => {
        this.da.emit('add-user', { token, type: 'minor' });
        this.status('donationalerts', 'connected', 'DonationAlerts подключён');
      });
      this.da.on('disconnect', () => this.status('donationalerts', 'disconnected', 'DA отключён'));
      this.da.on('connect_error', (err) => this.status('donationalerts', 'error', err.message));
      this.da.on('donation', (data) => {
        let d = data;
        if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return; } }
        this.ingest({
          id: d.id ? String(d.id) : undefined,
          source: 'donationalerts',
          user: d.username || d.name || 'аноним',
          amount: d.amount ?? d.sum,
          currency: d.currency || 'RUB',
          message: d.message || '',
          ts: d.created_at ? new Date(d.created_at).getTime() : Date.now(),
        });
      });
    } catch (err) {
      this.status('donationalerts', 'error', err.message);
    }
  }

  // ── DonateX (realtime SignalR-хаб) ────────────────────────────────────────
  /**
   * Донаты DonateX приходят через публичный SignalR-хаб
   * https://donatex.gg/api/public-donations-hub — токен из кабинета
   * (Настройки → API и доступ). Дедупликация по id: один донат может прийти
   * и как DonationCreated, и как DonationRerun (повтор/одобрение модерации).
   */
  async startDonateX() {
    const cfg = this.cfg().donateX || {};
    const token = String(cfg.token || '').trim();
    if (!cfg.enabled || !token) {
      this.status('donatex', 'idle', token ? 'DonateX выключен' : 'Не указан токен DonateX');
      return;
    }
    let signalR;
    try { signalR = require('@microsoft/signalr'); } catch {
      this.status('donatex', 'error', 'Не установлен @microsoft/signalr (npm install)');
      return;
    }
    const { HubConnectionBuilder, LogLevel, HttpTransportType } = signalR;
    try {
      const conn = new HubConnectionBuilder()
        .withUrl(cfg.hubUrl || 'https://donatex.gg/api/public-donations-hub', {
          accessTokenFactory: () => token,
          transport: HttpTransportType.WebSockets,
          skipNegotiation: true,
        })
        .withAutomaticReconnect([0, 2000, 5000, 10000, 20000])
        .configureLogging(LogLevel.Error)
        .build();

      conn.on('DonationCreated', (d) => this.onDonateX(d, 'created'));
      conn.on('DonationRerun', (d) => this.onDonateX(d, 'rerun'));
      conn.on('GoalUpdated', (goal) => {
        if (goal) this.bus.emitEvent('goal', goal);
      });
      conn.onreconnecting(() => this.status('donatex', 'reconnecting', 'DonateX: переподключение…'));
      conn.onreconnected(() => this.status('donatex', 'connected', 'DonateX снова на связи'));
      conn.onclose(() => this.status('donatex', 'disconnected', 'DonateX: соединение закрыто'));

      this.dx = conn;
      await conn.start();
      this.status('donatex', 'connected', 'DonateX подключён (realtime)');
    } catch (err) {
      const hint = /401|403|closed|negotiat/i.test(err.message)
        ? ' — проверьте токен и scope donations.subscribe'
        : '';
      this.status('donatex', 'error', `${err.message}${hint}`);
      this.dx = null;
    }
  }

  /** Приведение доната DonateX к общему формату */
  onDonateX(d, kind) {
    if (!d || !d.id) return;
    if (this.dxSeen.has(d.id)) return; // один и тот же донат: created + rerun
    this.dxSeen.add(d.id);
    if (this.dxSeen.size > 1000) this.dxSeen = new Set([...this.dxSeen].slice(-500));

    const amount = Number(d.amountInRub ?? d.amount) || 0;
    this.ingest({
      id: String(d.id),
      source: 'donatex',
      user: d.username || 'аноним',
      amount,
      currency: d.currency || 'RUB',
      // голосовые/кружочки: текста нет — подставим расшифровку ответа ИИ, если есть
      message: d.message || (d.aiResponse ? String(d.aiResponse) : ''),
      ts: d.timestamp ? new Date(d.timestamp).getTime() : Date.now(),
      // поле musicLink DonateX — прямой заказ трека средствами сервиса
      musicLink: d.musicLink || null,
      voice: {
        url: d.voiceMessagePath || d.paidVoice || d.voiceFilePath || null,
        video: d.videoMessagePath || null,
        poster: d.videoMessagePosterPath || null,
        durationMs: d.videoMessageDurationMs || d.voiceMessageDurationMs || null,
      },
      isTest: Boolean(d.isTest),
      rerun: kind === 'rerun',
      raw: kind,
    });
  }

  /** Тестовый донат через API DonateX (проверка связки без денег зрителей) */
  async testDonateX({ username = 'Тестер', amount = 100, message = 'Тестовый донат' } = {}) {
    const token = String(this.cfg().donateX?.token || '').trim();
    if (!token) throw new Error('Не указан токен DonateX');
    const res = await fetch(`${this.cfg().donateX?.baseUrl || 'https://donatex.gg/api'}/v1/test-donation`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, amount, currency: 'RUB', message }),
    });
    if (!res.ok) throw new Error(`DonateX ${res.status}`);
    return true;
  }

  /** Профиль канала — быстрая проверка, что токен живой */
  async donateXProfile() {
    const token = String(this.cfg().donateX?.token || '').trim();
    if (!token) throw new Error('Не указан токен DonateX');
    const res = await fetch(`${this.cfg().donateX?.baseUrl || 'https://donatex.gg/api'}/v1/user/me`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`DonateX ${res.status}`);
    return res.json();
  }

  // ── DonatePay ─────────────────────────────────────────────────────────────
  startDonatePay() {
    const cfg = this.cfg().donatePay || {};
    const token = String(cfg.token || '').trim();
    if (!cfg.enabled || !token) return;
    const poll = async () => {
      try {
        const res = await fetch(
          `https://donatepay.ru/api/v1/notifications?access_token=${encodeURIComponent(token)}&limit=10`,
          { headers: { Accept: 'application/json', 'User-Agent': 'stream-hub/1.0' } },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const list = (json.data || json.notifications || []).slice().reverse();
        for (const item of list) {
          const id = String(item.id || item.notification_id || '');
          if (!id || id === this.lastDonatePayId) continue;
          this.lastDonatePayId = id;
          if (item.type && item.type !== 'donation') continue;
          this.ingest({
            id,
            source: 'donatepay',
            user: item.what || item.name || 'аноним',
            amount: item.sum ?? item.amount,
            currency: item.currency || 'RUB',
            message: item.comment || item.message || '',
            ts: item.date ? new Date(item.date).getTime() : Date.now(),
          });
        }
        this.status('donatepay', 'connected', 'DonatePay опрос активен');
      } catch (err) {
        this.status('donatepay', 'error', err.message);
      }
    };
    poll();
    this.pollTimer = setInterval(poll, Math.max(10, this.cfg().pollSeconds || 20) * 1000);
  }

  // ── Демо ──────────────────────────────────────────────────────────────────
  startDemo() {
    const users = ['Mira', 'NightFox', 'kotleta_2007', 'Dr_Zlo', 'SanyaPlay', 'lulu'];
    const messages = ['На бит!', 'Лучший стрим', 'Закажи трек', 'Сделай клип!', 'Привет из Владивостока'];
    const money = [50, 100, 150, 200, 500, 1000];
    const pick = (a) => a[Math.floor(Math.random() * a.length)];
    this.demoTimer = setInterval(() => {
      const withClip = Math.random() < 0.25;
      this.ingest({
        source: 'demo',
        user: pick(users),
        amount: pick(money),
        currency: 'RUB',
        message: withClip ? `Лови клип! https://clips.twitch.tv/AwkwardHelplessSalamanderSwiftRage` : pick(messages),
      });
    }, 14000);
    this.status('demo', 'connected', 'Демо-донаты каждые 14 с');
  }

  /** Универсальный вебхук: любые сервисы (StreamElements, Streamlabs, свой бот) */
  handleWebhook(body, headers = {}) {
    const secret = this.cfg().webhookSecret;
    if (secret) {
      const provided = headers['x-webhook-secret'] || body?.secret;
      if (provided !== secret) {
        const err = new Error('Неверный webhook secret');
        err.status = 401;
        throw err;
      }
    }
    const type = body.type && !/^donation$/i.test(body.type) ? body.type : 'webhook';
    const source = body.source || body.provider || type;
    // StreamElements/Streamlabs кладут данные в data/donation
    const player = body.data?.donation || body.donation || body.data || {};
    const amount = body.amount ?? body.sum ?? player.amount ?? player.sum ?? 0;
    const user = body.user || body.username || body.from || body.name || body.donator
      || player.username || player.name || player.from || player.gifter || 'аноним';
    const message = body.message || body.comment || body.note || player.message || player.comment || '';
    return this.ingest({ source, user, amount, currency: body.currency || 'RUB', message, raw: body });
  }

  status(source, state, message) {
    this.bus.emitEvent('adapter', { platform: source, state, message });
    this.logger.info(`[${source}] ${state}: ${message}`);
  }
}

module.exports = { DonationHub };
