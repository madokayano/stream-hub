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
    if (!slug) {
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
    // закрываем предыдущий сокет и сразу «забываем» его: обработчик close
    // сравнивает сокет с текущим и на старом ничего не переподключает
    this.stop(true);
    const ws = new WebSocket(PUSHER_URL, { headers: { 'User-Agent': 'Mozilla/5.0 stream-hub' } });
    this.ws = ws;

    ws.on('open', () => {
      if (this.ws !== ws) return;
      this.connected = true;
      this.status('connected', `Чат Kick подключён (${slug})`);
      this.pingTimer = setInterval(() => this.send({ event: 'pusher:ping', data: {} }), 120000);
      this.subscribe();
    });

    ws.on('message', (raw) => this.handleMessage(raw.toString()));

    ws.on('close', () => {
      // старый сокет (уже заменён или закрыт намеренно) — молча выходим
      if (this.ws !== ws) return;
      this.ws = null;
      this.connected = false;
      clearInterval(this.pingTimer);
      this.pingTimer = null;
      this.status('reconnecting', 'Kick: переподключение через 10 с');
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => this.start(), 10000);
    });

    ws.on('error', (err) => this.status('error', `Kick WS: ${err.message}`));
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
    // ВАЖНО: флаг «это мы сами закрыли сокет» нужен обработчику 'close',
    // который вызывается АСИНХРОННО. Раньше его сбрасывали сразу же, и
    // штатное отключение (например, при перезапуске адаптеров) планировало
    // лишнее переподключение — два сокета на один канал.
    this.stopping = silent === true;
    clearInterval(this.pingTimer);
    clearTimeout(this.reconnectTimer);
    if (this.ws) { try { this.ws.close(); } catch { /* ignore */ } this.ws = null; }
    this.connected = false;
  }

  status(state, message) {
    this.bus.emitEvent('adapter', { platform: 'kick', state, message });
    this.logger.info(`[kick] ${state}: ${message}`);
  }

  /**
   * Отправка в чат Kick. Официального публичного chat-API у Kick нет,
   * поэтому используем тот же web-endpoint, что и сайт, с токеном из окна входа.
   * token = значение cookie "session_token" (его сохраняет окно «Войти»).
   */
  async sendMessage(text, channelOverride) {
    const cfg = this.cfg();
    const token = String(cfg.sessionToken || cfg.token || '').trim();
    const slug = String(channelOverride || cfg.channel || '').trim().toLowerCase();
    if (!token) return { ok: false, error: 'Войдите в Kick (кнопка «Войти» в Настройках)' };
    if (!slug) return { ok: false, error: 'Не указан канал Kick в настройках' };

    try {
      const msg = String(text || '').slice(0, 500);
      const res = await fetch(`https://kick.com/api/v2/messages/send/${encodeURIComponent(slug)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          Cookie: `session_token=${token}`,
          'X-CSRF-Token': cfg.xsrf || token,
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) stream-hub',
          Referer: `https://kick.com/${slug}`,
        },
        body: JSON.stringify({
          content: msg,
          type: 'message',
          message_ref: String(Date.now()),
        }),
      });
      if (res.status === 401 || res.status === 403) {
        return { ok: false, error: 'Kick: сессия истекла — войдите заново кнопкой «Войти»' };
      }
      if (!res.ok) return { ok: false, error: `Kick ответил ${res.status} — войдите заново кнопкой «Войти»` };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `Kick: ${err.message}` };
    }
  }
}

module.exports = { KickAdapter };
