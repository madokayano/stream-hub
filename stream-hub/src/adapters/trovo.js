'use strict';
/**
 * Адаптер Trovo (beta). Официальный чат требует Client-Id приложения из
 * dev-портала Trovo (open.trovo.live). Токен чата живёт 20 минут — обновляем
 * автоматически. WS-эндпоинт можно переопределить в настройках (wsUrl).
 */
const WebSocket = require('ws');

const WS_URL = 'wss://open-chat.trovo.live/chat';

class TrovoAdapter {
  constructor(bus, state, logger) {
    this.name = 'trovo';
    this.bus = bus;
    this.state = state;
    this.logger = logger;
    this.ws = null;
    this.connected = false;
    this.refreshTimer = null;
  }

  cfg() {
    return this.state.config.trovo || {};
  }

  async start() {
    const { channelId, clientId } = this.cfg();
    if (!this.cfg().enabled || !channelId) {
      this.status('idle', channelId ? 'Trovo выключен' : 'Не указан channelId Trovo');
      return;
    }
    if (!clientId) {
      this.status('error', 'Trovo: нужен Client-Id из dev-портала');
      return;
    }
    try {
      const token = await this.fetchToken();
      this.connect(token);
      this.refreshTimer = setInterval(async () => {
        const fresh = await this.fetchToken().catch(() => null);
        if (fresh) this.connect(fresh);
      }, 18 * 60 * 1000);
    } catch (err) {
      this.status('error', `Trovo: ${err.message}`);
    }
  }

  async fetchToken() {
    const { channelId, clientId } = this.cfg();
    const res = await fetch(`https://open-api.trovo.live/openplatform/chat/channel-token/${channelId}`, {
      headers: { 'Client-Id': clientId, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`token endpoint ${res.status}`);
    const json = await res.json();
    if (!json.token) throw new Error('токен не получен');
    return json.token;
  }

  connect(token) {
    if (this.ws) { try { this.ws.close(); } catch { /* ignore */ } }
    this.ws = new WebSocket(this.cfg().wsUrl || WS_URL, { headers: { 'User-Agent': 'stream-hub/1.0' } });
    this.ws.on('open', () => {
      this.connected = true;
      this.status('connected', 'Чат Trovo подключён');
      const pkt = {
        type: 'AUTH',
        nonce: String(Date.now()),
        data: { token, username: this.cfg().channelId },
      };
      this.ws.send(JSON.stringify(pkt));
    });
    this.ws.on('message', (raw) => this.handle(raw.toString()));
    this.ws.on('close', () => { this.connected = false; });
    this.ws.on('error', (err) => this.status('error', `Trovo WS: ${err.message}`));
  }

  handle(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'PING') { this.ws?.send(JSON.stringify({ type: 'PONG', data: msg.data })); return; }
    if (msg.type !== 'CHAT') return;
    const echo = msg.echo || {};
    const user = echo.nick_name || echo.user_name || 'зритель';
    const badges = echo.roles || [];
    this.bus.emitEvent('chat', {
      platform: 'trovo',
      id: echo.msg_id || `${echo.send_time}-${user}`,
      user,
      avatar: echo.avatar || null,
      userColor: null,
      text: echo.content || '',
      badges,
      isMod: badges.some((r) => /mod|creator|streamer/i.test(String(r))),
      isOwner: badges.some((r) => /creator|streamer/i.test(String(r))),
      ts: Number(echo.send_time) || Date.now(),
    });
  }

  stop() {
    clearInterval(this.refreshTimer);
    if (this.ws) { try { this.ws.close(); } catch { /* ignore */ } this.ws = null; }
    this.connected = false;
  }

  status(state, message) {
    this.bus.emitEvent('adapter', { platform: 'trovo', state, message });
    this.logger.info(`[trovo] ${state}: ${message}`);
  }

  sendMessage() { return false; }
}

module.exports = { TrovoAdapter };
