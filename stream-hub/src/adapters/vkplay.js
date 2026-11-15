'use strict';
/**
 * Адаптер VK Play Live.
 * У платформы нет публичного chat-API, поэтому реализованы два пути:
 *  1) wsUrl — если у вас есть свой мост/прокси (например, расширение-скрейпер),
 *     присылающий JSON вида {user, text, color, badges, ts}.
 *  2) HTTP-вебхук /api/vkplay/chat — любой внешний бот может POST-ить сообщения.
 * Так чат VK Play попадает в общий мультичат без хрупкого скрейпинга.
 */
const WebSocket = require('ws');

class VkPlayAdapter {
  constructor(bus, state, logger) {
    this.name = 'vkplay';
    this.bus = bus;
    this.state = state;
    this.logger = logger;
    this.ws = null;
    this.connected = false;
  }

  cfg() {
    return this.state.config.vkplay || {};
  }

  start() {
    const { wsUrl, enabled, channelUrl } = this.cfg();
    if (!enabled) { this.status('idle', 'VK Play выключен'); return; }
    if (!wsUrl) {
      this.status('idle', channelUrl
        ? `Мост не задан. Шлите сообщения на POST /api/vkplay/chat (${channelUrl})`
        : 'Укажите wsUrl моста или используйте вебхук');
      return;
    }
    this.stop();
    this.ws = new WebSocket(wsUrl, { headers: { 'User-Agent': 'stream-hub/1.0' } });
    this.ws.on('open', () => { this.connected = true; this.status('connected', `Мост VK Play: ${wsUrl}`); });
    this.ws.on('message', (raw) => {
      try {
        const d = JSON.parse(raw.toString());
        this.push(d);
      } catch { /* ignore */ }
    });
    this.ws.on('close', () => { this.connected = false; this.status('disconnected', 'Мост отключён'); });
    this.ws.on('error', (err) => this.status('error', err.message));
  }

  push(d) {
    this.bus.emitEvent('chat', {
      platform: 'vkplay',
      id: d.id || `${d.ts || Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      user: d.user || d.username || 'зритель',
      avatar: d.avatar || null,
      userColor: d.color || null,
      text: String(d.text || d.message || ''),
      badges: d.badges || [],
      isMod: Boolean(d.isMod),
      isOwner: Boolean(d.isOwner),
      ts: Number(d.ts) || Date.now(),
    });
    return true;
  }

  stop() {
    if (this.ws) { try { this.ws.close(); } catch { /* ignore */ } this.ws = null; }
    this.connected = false;
  }

  status(state, message) {
    this.bus.emitEvent('adapter', { platform: 'vkplay', state, message });
    this.logger.info(`[vkplay] ${state}: ${message}`);
  }

  sendMessage() { return false; }
}

module.exports = { VkPlayAdapter };
