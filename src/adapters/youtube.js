'use strict';
/**
 * Адаптер YouTube: чат через youtube-chat (внутренний innertube-эндпоинт),
 * плюс Super Chat как донат-событие.
 */
const { LiveChat } = require('youtube-chat');

class YouTubeAdapter {
  constructor(bus, state, logger) {
    this.name = 'youtube';
    this.bus = bus;
    this.state = state;
    this.logger = logger;
    this.chat = null;
    this.connected = false;
  }

  cfg() {
    return this.state.config.youtube || {};
  }

  start() {
    const liveId = String(this.cfg().liveId || '').trim();
    if (!this.cfg().enabled || !liveId) {
      this.status('idle', liveId ? 'YouTube выключен в настройках' : 'Не указан ID/sttranca трансляции');
      return;
    }
    this.stop();
    this.chat = new LiveChat({ liveId });

    this.chat.on('start', () => {
      this.connected = true;
      this.status('connected', `Чат YouTube подключён (${liveId})`);
    });
    this.chat.on('end', () => {
      this.connected = false;
      this.status('disconnected', 'Трансляция завершилась');
    });
    this.chat.on('error', (err) => {
      this.status('error', err?.message || String(err));
    });
    this.chat.on('chat', (item) => {
      const text = (item.message || []).map((m) => m.text || m.emojiText || '').join('');
      const role = item.isOwner ? 'owner' : item.isModerator ? 'moderator' : '';
      this.bus.emitEvent('chat', {
        platform: 'youtube',
        id: item.id,
        user: item.author?.name || 'зритель',
        avatar: item.author?.thumbnail?.url || null,
        userColor: null,
        text,
        badges: [role].filter(Boolean),
        isMod: item.isModerator || item.isOwner,
        isOwner: item.isOwner,
        ts: item.timestamp ? new Date(item.timestamp).getTime() : Date.now(),
      });
      if (item.superchat) {
        const amount = Number(String(item.superchat.amount).replace(/[^\d.]/g, '')) || 0;
        this.bus.emitEvent('donation', {
          platform: 'youtube',
          source: 'superchat',
          user: item.author?.name || 'зритель',
          amount,
          currency: String(item.superchat.amount).replace(/[\d.,\s]/g, '') || 'SUPERCHAT',
          raw: item.superchat.amount,
          message: text,
        });
      }
    });

    this.chat.start().catch((err) => this.status('error', err.message));
  }

  stop() {
    if (this.chat) { try { this.chat.stop('panel'); } catch { /* ignore */ } this.chat = null; }
    this.connected = false;
  }

  status(state, message) {
    this.bus.emitEvent('adapter', { platform: 'youtube', state, message });
    this.logger.info(`[youtube] ${state}: ${message}`);
  }

  sendMessage() {
    return false; // отправка в YT-чат требует OAuth — не поддерживается
  }
}

module.exports = { YouTubeAdapter };
