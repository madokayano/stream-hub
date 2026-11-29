'use strict';
/**
 * Клипы.
 *  1) fromDonation — из сообщения доната вытаскиваем ссылку на клип → оверлей проигрывает.
 *  2) autoCreate   — команда !clip в чате → создаём клип через Twitch Helix
 *                    (с кулдауном и модерацией) и сразу отправляем в эфир.
 *  3) Обычные ссылки на YouTube/файлы тоже принимаются — плеер один.
 */

// Только настоящие клипы. Обычные ссылки YouTube/SoundCloud — это треки,
// они уходят в музыкальную очередь, а не в клип-алерт.
const CLIP_HOSTS = [
  { re: /clips\.twitch\.tv\/([\w-]+)/i, platform: 'twitch', id: 1, isTwitchHost: true },
  { re: /twitch\.tv\/[\w-]+\/clip\/([\w-]+)/i, platform: 'twitch', id: 1 },
  { re: /kick\.com\/[\w-]+\?clip=clip_([\w-]+)/i, platform: 'kick', id: 1 },
  { re: /kick\.com\/[\w-]+\/clips\/clip_([\w-]+)/i, platform: 'kick', id: 1 },
  { re: /kick\.com\/clip\/clip_([\w-]+)/i, platform: 'kick', id: 1 },
  { re: /youtube\.com\/clip\/([\w-]+)/i, platform: 'youtube', id: 1 },
];

class ClipService {
  constructor(bus, state, logger, twitch, player) {
    this.bus = bus;
    this.state = state;
    this.logger = logger;
    this.twitch = twitch;
    this.player = player; // = TrackQueue (общий плеер)
    this.lastAutoAt = 0;
  }

  static parse(text) {
    const raw = String(text || '');
    for (const host of CLIP_HOSTS) {
      const m = raw.match(host.re);
      if (!m) continue;
      const id = m[host.id];
      // ВАЖНО: ссылка вида twitch.tv/КАНАЛ/clips (и /videos, /about) —
      // это страница канала, а не клип. Раньше «clips» из неё принималось
      // за id клипа, и в эфир уходил пустой клип. Пропускаем такие адреса.
      if (host.isTwitchHost && /^(clips|videos|about|schedule|chat|directory)$/i.test(id)) continue;
      const start = raw.indexOf(m[0]);
      const url = /^https?:/i.test(m[0]) ? m[0] : `https://${m[0]}`;
      return { platform: host.platform, id, url, raw: raw.slice(Math.max(0, start), start + 200).split(/\s+/)[0] };
    }
    return null;
  }

  summary() {
    return {
      items: this.state.clips.items.slice(0, 40),
      lastAutoAt: this.lastAutoAt,
      cooldownSec: this.state.config.clips.cooldownSec,
      autoCreate: this.state.config.clips.autoCreate,
    };
  }

  /** Проверяем, есть ли клип в тексте (донат или сообщение) */
  async handleText({ user, platform, text, source = 'chat' }) {
    if (!this.state.config.clips.fromDonation && source === 'donation') return null;
    const found = ClipService.parse(text);
    if (!found) return null;
    return this.play(found, { user, platform, via: source });
  }

  async play(parsed, { user, platform, via, clipId }) {
    const clipIdFinal = clipId || parsed.id;
    let meta = { title: null, thumb: null, duration: null };
    if (parsed.platform === 'twitch' && this.twitch?.accessToken) {
      try {
        const info = await this.twitch.getClip(parsed.id);
        meta = { title: info.title, thumb: info.thumbnail, duration: info.duration };
      } catch (err) {
        this.logger.warn(`[clips] метаданные клипа Twitch: ${err.message}`);
      }
    }
    const track = {
      id: `clip-${Date.now().toString(36)}`,
      title: meta.title ? `${meta.title}` : `Клип ${parsed.id}`,
      artist: parsed.platform === 'twitch' ? 'Twitch Clip' : parsed.platform,
      duration: meta.duration || null,
      thumb: meta.thumb || null,
      url: parsed.url,
      embedUrl: this.resolveEmbed(parsed),
      source: parsed.platform,
      kind: 'clip',
      requestedBy: user || 'зритель',
      platform: platform || 'manual',
      via: via || 'donation',
      createdAt: Date.now(),
      isClip: true,
      clipId: clipIdFinal,
    };
    // Клип идёт первым в очереди и по умолчанию перебивает текущий трек:
    // донат на клип должен выйти в эфир сразу, а не через 4 минуты.
    if (this.state.config.clips.fromDonation) {
      this.player.queue.unshift(track);
      const interrupt = this.state.config.clips.interrupt !== false;
      if (interrupt && this.player.current && !this.player.current.isClip) {
        this.player.next();
      } else {
        this.player.maybeStart();
        this.player.broadcast();
      }
    }
    const record = {
      id: track.id, clipId: clipIdFinal, url: parsed.url, platform: parsed.platform,
      user, via, title: track.title, thumb: track.thumb, ts: Date.now(),
    };
    this.state.addClip(record);
    this.bus.emitEvent('clip', record);
    this.logger.info(`[clips] ${parsed.platform} ${parsed.id} от ${user} (${via})`);
    return record;
  }

  resolveEmbed(parsed) {
    switch (parsed.platform) {
      case 'twitch': return `https://clips.twitch.tv/embed?clip=${parsed.id}&parent=${this.parentHosts()}&autoplay=true&muted=false`;
      case 'kick': return `https://kick.com/embed/clip/clip_${parsed.id}?autoplay=true`;
      case 'youtube': return `https://www.youtube-nocookie.com/embed/${parsed.id}?autoplay=1&rel=0`;
      default: return null;
    }
  }

  parentHosts() {
    // Twitch embed требует parent; для локального OBS/Electron это localhost
    return 'localhost';
  }

  /** !clip из чата → создаём клип через Twitch */
  async autoCreate({ user, platform }) {
    const cfg = this.state.config.clips;
    if (!cfg.autoCreate) throw new Error('Авто-создание клипов выключено');
    const now = Date.now();
    if (now - this.lastAutoAt < cfg.cooldownSec * 1000) {
      const left = Math.ceil((cfg.cooldownSec * 1000 - (now - this.lastAutoAt)) / 1000);
      throw new Error(`Кулдаун: ${left} с`);
    }
    this.lastAutoAt = now;
    const clip = await this.twitch.createClip();
    // Важно: id созданного клипа НЕ равен id записи (track.id = clip-xxxx).
    // Без clipId оверлей клипов не знает, что показывать, и молчит.
    return this.play({ platform: 'twitch', id: clip.id, url: clip.url, raw: clip.url }, {
      user, platform, via: 'command', clipId: clip.id,
    });
  }
}

module.exports = { ClipService };
