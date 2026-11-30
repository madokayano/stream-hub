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
    if (!liveId) {
      this.status('idle', liveId ? 'YouTube выключен в настройках' : 'Не указан ID/ссылка трансляции');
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

  /**
   * Отправка в чат YouTube.
   * Использует cookie, полученные окном «Войти» (SAPISID + __Secure-3PSID),
   * и внутренний эндпоинт innertube send_message — тот же, что у сайта.
   */
  async sendMessage(text) {
    const cfg = this.cfg();
    const cookie = String(cfg.cookie || '').trim();
    const liveId = String(cfg.liveId || '').trim();
    if (!cookie) return { ok: false, error: 'Войдите в YouTube (кнопка «Войти» в Настройках)' };
    if (!liveId) return { ok: false, error: 'Не указан ID трансляции YouTube' };
    /**
     * ВАЖНО: continuation/senderId/chatParams нигде не заполняются —
     * библиотека youtube-chat их наружу не отдаёт. Раньше проверка на них
     * стояла заведомо ложной, и ответы бота в чат YouTube не уходили НИКОГДА,
     * но ошибка выглядела как «подождите пару секунд» (бесконечно).
     * Честно говорим, что не поддерживается, вместо тихого вранья.
     */
    if (!this.continuation || !this.senderId) {
      return {
        ok: false,
        error: 'Отправка в чат YouTube пока не поддерживается — читать чат и Super Chat можно, писать нет',
      };
    }

    try {
      const body = {
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20250101.00.00',
            hl: 'ru',
            gl: 'RU',
            visitorData: this.visitorData || undefined,
          },
        },
        params: this.sendParams || undefined,
        externalVideoId: liveId,
        liveChatParams: this.chatParams || undefined,
        richMessage: { textSegments: [{ text: String(text || '').slice(0, 200) }] },
      };

      const res = await fetch(
        `https://www.youtube.com/youtubei/v1/live_chat/send_message?key=${this.innertubeKey || ''}&prettyPrint=false`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: cookie,
            'X-Goog-Visitor-Id': this.visitorData || '',
            'X-Origin': 'https://www.youtube.com',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) stream-hub',
            Referer: 'https://www.youtube.com/',
          },
          body: JSON.stringify(body),
        },
      );
      if (res.status === 401 || res.status === 403) {
        return { ok: false, error: 'YouTube: сессия истекла — войдите заново кнопкой «Войти»' };
      }
      if (!res.ok) return { ok: false, error: `YouTube ответил ${res.status} — войдите заново` };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `YouTube: ${err.message}` };
    }
  }

  /** Cookie из формы входа: превращаем в строку для заголовка */
  setCookie(raw) {
    this.cookie = String(raw || '').trim();
  }
}

module.exports = { YouTubeAdapter };
