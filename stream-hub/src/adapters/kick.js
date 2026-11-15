'use strict';
/**
 * Адаптер Kick — нативный Pusher-WebSocket (без сторонних SDK).
 * 1) получаем chatroom.id канала через публичный API Kick
 * 2) авторизуемся в Pusher-приложении чата Kick
 * 3) подписываемся на канал чата и парсим ChatMessageEvent
 */
const WebSocket = require('ws');

const PUSHER_URL = 'wss://ws-us2.pusher.com/app/32cbd69e4b950bf97679?client=js&version=7.4.0&format=plaintext';
const CHAT_EVENTS = ['App\\Events\\ChatMessageEvent', 'App\\Events\\ChatMessageSentEvent'];

class KickAdapter {
  constructor(bus, state, logger) {
    this.name = 'kick';
    this.bus = bus;
    this.state = state;
    this.logger = logger;
    this.ws = null;
    this.connected = false;
    this.channelId = null;
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.seen = new Set();
  }

  cfg() {
    return this.state.config.kick || {};
  }

  async start() {
    const slug = String(this.cfg().channel || '').trim().toLowerCase();
    if (!this.cfg().enabled || !slug) {
      this.status('idle', slug ? 'Kick выключен' : 'Не указан канал Kick');
      return;
    }
    try {
      const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`, {
        headers: { 'User-Agent': 'stream-hub/1.0', Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`Kick API ${res.status} (канал не найден или закрыт)`);
      const json = await res.json();
      this.channelId = json?.chatroom?.id;
      if (!this.channelId) throw new Error('Не удалось получить chatroom.id');
      this.connectPusher(slug);
    } catch (err) {
      this.status('error', `${err.message}${err.cause ? ` (${err.cause.code || err.cause.message})` : ''}`);
    }
  }

  connectPusher(slug) {
    this.stop(true);
    this.ws = new WebSocket(PUSHER_URL, { headers: { 'User-Agent': 'Mozilla/5.0 stream-hub' } });

    this.ws.on('open', () => {
      this.connected = true;
      this.status('connected', `Чат Kick подключён (${slug})`);
      this.pingTimer = setInterval(() => this.send({ event: 'pusher:ping', data: {} }), 120000);
      this.subscribe();
    });

    this.ws.on('message', (raw) => this.handleMessage(raw.toString()));

    this.ws.on('close', () => {
      this.connected = false;
      clearInterval(this.pingTimer);
      this.pingTimer = null;
      if (!this.stopping) {
        this.status('reconnecting', 'Kick: переподключение через 10 с');
        this.reconnectTimer = setTimeout(() => this.start(), 10000);
      }
    });

    this.ws.on('error', (err) => this.status('error', `Kick WS: ${err.message}`));
  }

  send(obj) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  async subscribe() {
    const channel = `chatrooms.${this.channelId}.v2`;
    try {
      const res = await fetch(
        `https://ws-us2.pusher.com/app/32cbd69e4b950bf97679?client=js&version=7.4.0&format=plaintext`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ data: JSON.stringify({ auth: '', channel, channel_data: '' }) }),
        },
      );
      const text = await res.text();
      let auth = {};
      try { auth = JSON.parse(JSON.parse(text).data || '{}'); } catch { /* ignore */ }
      this.send({ event: 'pusher:subscribe', data: { auth: auth.auth || '', channel } });
    } catch (err) {
      // Публичные каналы часто подписываются без auth — пробуем напрямую
      this.send({ event: 'pusher:subscribe', data: { auth: '', channel } });
      this.logger.warn(`[kick] auth fallback: ${err.message}`);
    }
  }

  handleMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.event === 'pusher:ping') { this.send({ event: 'pusher:pong', data: {} }); return; }
    if (msg.event === 'pusher_internal:subscription_succeeded') return;
    if (!CHAT_EVENTS.includes(msg.event)) return;

    let data = msg.data;
    if (typeof data === 'string') { try { data = JSON.parse(data); } catch { return; } }
    const id = data?.id || `${data?.created_at}-${data?.sender?.username}`;
    if (this.seen.has(id)) return;
    this.seen.add(id);
    if (this.seen.size > 500) this.seen = new Set([...this.seen].slice(-250));

    const badges = (data?.sender?.identity?.badges || []).map((b) => b.type);
    this.bus.emitEvent('chat', {
      platform: 'kick',
      id,
      user: data?.sender?.username || 'зритель',
      avatar: data?.sender?.profile_pic || null,
      userColor: data?.sender?.identity?.color || null,
      text: data?.content || '',
      badges,
      isMod: badges.some((b) => /moderator|broadcaster/i.test(b)),
      isOwner: badges.some((b) => /broadcaster/i.test(b)),
      ts: data?.created_at ? new Date(data.created_at).getTime() : Date.now(),
    });
  }

  stop(silent) {
    this.stopping = silent === true;
    clearInterval(this.pingTimer);
    clearTimeout(this.reconnectTimer);
    if (this.ws) { try { this.ws.close(); } catch { /* ignore */ } this.ws = null; }
    this.connected = false;
    this.stopping = false;
  }

  status(state, message) {
    this.bus.emitEvent('adapter', { platform: 'kick', state, message });
    this.logger.info(`[kick] ${state}: ${message}`);
  }

  sendMessage() { return false; }
}

module.exports = { KickAdapter };
