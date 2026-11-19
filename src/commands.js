'use strict';
/**
 * Чат-команды и автоматизация:
 *  • начисление баллов за сообщения
 *  • !sr <ссылка|название> — трек за баллы
 *  • !clip — клип за баллы (через Twitch API)
 *  • донат с суммой >= цены трека → трек автоматически
 *  • донат со ссылкой на клип → клип в эфир
 */
const { Resolver } = require('./resolver');
const { ClipService } = require('./clips');

class CommandEngine {
  constructor({ bus, state, logger, player, clips, twitch, donations }) {
    this.bus = bus;
    this.state = state;
    this.logger = logger;
    this.player = player;
    this.clips = clips;
    this.twitch = twitch;
    this.donations = donations;
    this.cooldowns = new Map(); // platform:user -> ts
  }

  get cfg() { return this.state.config.points; }

  reply(text, platform) {
    this.bus.emitEvent('bot', { text, platform });
    if (platform === 'twitch' && this.twitch?.connected) this.twitch.sendMessage(text);
    return text;
  }

  /** Начисление баллов за сообщение (с кулдауном) */
  awardPoints(msg) {
    if (!this.cfg.enabled) return;
    const key = this.state.balanceKey(msg.platform, msg.user);
    const last = this.cooldowns.get(key) || 0;
    if (Date.now() - last < this.cfg.cooldownSec * 1000) return;
    this.cooldowns.set(key, Date.now());
    const next = this.state.addPoints(msg.platform, msg.user, this.cfg.perMessage);
    this.bus.emitEvent('points', {
      platform: msg.platform, user: msg.user, points: next, delta: this.cfg.perMessage,
    });
  }

  /** Обработка сообщения чата: баллы + команды + клип-ссылка */
  async onChat(msg) {
    this.awardPoints(msg);
    const text = String(msg.text || '').trim();
    if (!text) return;

    // Твич-клипы больше не создаются.
    // Если в чат кинули ссылку на МУЗЫКУ (YouTube/Spotify/Яндекс/ВК) — это заказ трека.
    const musicLink = (msg.text || '').match(/https?:\/\/\S+/);
    if (musicLink && this.state.config.musicClips?.fromLink && (msg.isMod || msg.isOwner)) {
      const link = musicLink[0];
      if (/youtu|spotify|yandex|vk\.(com|ru)|soundcloud/i.test(link)) {
        await this.orderTrack({
          user: msg.platform + ':' + msg.user,
          displayUser: msg.user,
          platform: msg.platform,
          query: link,
          payPoints: false,
          free: true,
        });
        return;
      }
    }

    if (!text.startsWith('!')) return;
    const [cmdRaw, ...rest] = text.split(/\s+/);
    const cmd = cmdRaw.toLowerCase();
    const arg = rest.join(' ').trim();
    const c = this.cfg;

    try {
      if (cmd === c.commandPoints.toLowerCase()) {
        const points = this.state.getPoints(msg.platform, msg.user);
        return this.reply(`@${msg.user}, у тебя ${points} ${c.currencyName}`, msg.platform);
      }

      if (cmd === c.commandTop.toLowerCase()) {
        const top = this.state.topPoints(5);
        const line = top.map((t, i) => `${i + 1}) ${t.user} — ${t.points}`).join(' · ') || 'пока пусто';
        return this.reply(`Топ: ${line}`, msg.platform);
      }

      if (cmd === c.commandQueue.toLowerCase()) {
        const cur = this.player.current;
        const next = this.player.queue.slice(0, 3).map((t, i) => `${i + 1}. ${t.title}`).join(' | ');
        return this.reply(`Сейчас: ${cur ? cur.title : '—'}${next ? `. Далее: ${next}` : ''}`, msg.platform);
      }

      if (cmd === c.commandTrack.toLowerCase()) {
        if (!arg) return this.reply(`@${msg.user}, формат: ${c.commandTrack} <ссылка>`, msg.platform);

        // владелец канала и модераторы заказывают бесплатно
        const free = Boolean(msg.isOwner || msg.isMod);

        if (!free && !c.enabled) {
          return this.reply(`@${msg.user}, баллы выключены — трек можно заказать только за донат`, msg.platform);
        }

        if (!free) {
          const balance = this.state.getPoints(msg.platform, msg.user);
          if (balance < c.trackPrice) {
            return this.reply(
              `@${msg.user}, нужно ${c.trackPrice} ${c.currencyName}, у тебя ${balance}. Пиши в чат, чтобы копить`,
              msg.platform,
            );
          }
        }

        return await this.orderTrack({
          user: msg.platform + ':' + msg.user,
          displayUser: msg.user,
          platform: msg.platform,
          query: arg,
          payPoints: !free,
          free,
        });
      }

      if (cmd === c.commandClip.toLowerCase()) {
        // Клипы Twitch отключены. Команда работает как «заказать музыкальный клип»
        // — то же самое, что !sr, но трек играет с картинкой.
        if (!arg) return this.reply(`@${msg.user}, формат: ${c.commandClip} <ссылка на клип или трек>`, msg.platform);
        const free = Boolean(msg.isOwner || msg.isMod);
        if (!free && !c.enabled) {
          return this.reply(`@${msg.user}, баллы выключены — клип можно заказать только за донат`, msg.platform);
        }
        if (!free) {
          const balance = this.state.getPoints(msg.platform, msg.user);
          if (balance < c.clipPrice) {
            return this.reply(`@${msg.user}, нужно ${c.clipPrice} ${c.currencyName}, у тебя ${balance}`, msg.platform);
          }
        }
        return await this.orderTrack({
          user: msg.platform + ':' + msg.user,
          displayUser: msg.user,
          platform: msg.platform,
          query: arg,
          payPoints: !free,
          free,
          asClip: true,
        });
      }

      if (cmd === c.commandSkip.toLowerCase()) {
        if (!msg.isMod && !msg.isOwner) return this.reply('Пропускать треки может только модератор', msg.platform);
        this.player.next();
        return this.reply('Трек пропущен', msg.platform);
      }
    } catch (err) {
      this.bus.emitEvent('error', { scope: 'command', message: err.message });
      return this.reply(`@${msg.user}, ${err.message}`, msg.platform);
    }
  }

  /** Заказ трека за баллы (или бесплатно для модератора) */
  async orderTrack({ displayUser, platform, query, payPoints, free = false, asClip = false }) {
    const price = asClip ? this.cfg.clipPrice : this.cfg.trackPrice;
    if (payPoints && !free) {
      const balance = this.state.getPoints(platform, displayUser);
      if (balance < price) throw new Error(`нужно ${price} ${this.cfg.currencyName} (у тебя ${balance})`);
      this.state.addPoints(platform, displayUser, -price);
      this.bus.emitEvent('points', { platform, user: displayUser, points: balance - price, delta: -price });
    }
    const track = await this.player.request({
      query, user: displayUser, platform,
      via: asClip ? 'clip' : 'points',
      points: payPoints ? price : 0,
      asClip,
    });
    const left = Math.max(0, this.state.getPoints(platform, displayUser));
    const tail = free || !payPoints
      ? '(бесплатно)'
      : `Осталось ${left} ${this.cfg.currencyName}`;
    this.reply(`@${displayUser}, «${track.title}» в очереди (позиция ${this.player.queue.length}). ${tail}`, platform);
    return track;
  }

  async orderClip({ user, platform, payPoints, free = false }) {
    const price = this.cfg.clipPrice;
    if (payPoints && !free) {
      const balance = this.state.getPoints(platform, user);
      if (balance < price) throw new Error(`нужно ${price} ${this.cfg.currencyName} (у тебя ${balance})`);
      this.state.addPoints(platform, user, -price);
      this.bus.emitEvent('points', { platform, user, points: balance - price, delta: -price });
    }
    const record = await this.clips.autoCreate({ user, platform });
    this.reply(`@${user}, клип создан и уже в эфире`, platform);
    return record;
  }

  /**
   * Донат → трек/клип.
   * Правила (настраиваются через config.points):
   *  • в тексте есть ссылка на клип → клип
   *  • есть ссылка на трек → трек
   *  • сумма >= trackPrice и есть текст → трек по тексту (поиск)
   */
  async onDonation(donation) {
    const text = String(donation.message || '');
    const price = this.state.config.points.trackPrice;

    // DonateX: поле musicLink — заказ музыки средствами самого сервиса
    if (donation.musicLink) {
      try {
        await this.player.request({
          query: donation.musicLink,
          user: donation.user,
          platform: donation.platform,
          via: 'donation',
          points: donation.amount,
        });
      } catch (err) {
        this.bus.emitEvent('error', { scope: 'donatex-music', message: err.message });
      }
      return;
    }

    const clipParsed = ClipService.parse(text);
    if (clipParsed && this.state.config.clips.fromDonation) {
      await this.clips.handleText({ user: donation.user, platform: donation.platform, text, source: 'donation' });
      return;
    }

    const url = Resolver.extractUrl(text);
    const amountRub = donation.amount;
    if ((url || text.trim()) && amountRub >= price) {
      try {
        await this.player.request({
          query: url || text,
          user: donation.user,
          platform: donation.platform,
          via: 'donation',
          points: donation.amount,
        });
        this.bus.emitEvent('bot', {
          text: `@${donation.user}, трек по донату добавлен`,
          platform: donation.platform,
        });
      } catch (err) {
        this.bus.emitEvent('error', { scope: 'donation-track', message: err.message });
        this.reply(`@${donation.user}, не смог добавить трек: ${err.message}`, donation.platform);
      }
    }
  }
}

module.exports = { CommandEngine };
