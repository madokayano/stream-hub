'use strict';
/**
 * Баллы канала Twitch → заказ трека БЕЗ команд.
 *
 * Как это работает:
 *  1) в канале есть награда (Channel Points) «Заказать трек»
 *  2) зритель нажимает её в чате Twitch и вписывает ссылку/название
 *  3) этот модуль раз в несколько секунд спрашивает Twitch про невыполненные
 *     награды, ставит трек в очередь и отмечает награду выполненной
 *  4) если трек поставить не удалось — награда отменяется, баллы возвращаются
 *
 * Никаких вебхуков и публичных адресов не нужно — только исходящие запросы.
 */
class PointsRewards {
  constructor({ bus, state, logger, twitch, player }) {
    this.bus = bus;
    this.state = state;
    this.logger = logger;
    this.twitch = twitch;
    this.player = player;
    this.timer = null;
    this.reward = null;
    this.busy = false;
    this.seen = new Set();
  }

  get cfg() {
    return this.state.config.twitchRewards || {};
  }

  /**
   * Сколько заказов уже отыграно ДО запуска программы.
   *
   * Проблема, которую это решает: награда с «Skip Queue» отдаёт заказы уже
   * со статусом FULFILLED, а их история на сервере Twitch хранится долго.
   * Раньше после каждой перезагрузки программы (а это бывает при каждом
   * обновлении и каждом «Сохранить настройки») в очередь заново падали
   * СТАРЫЕ выполненные заказы — те, за которые зрители уже получили трек.
   * Теперь при старте запоминаем всё, что уже было, и работаем только с новым.
   */
  start() {
    this.stop();
    this.baseline = 0;
    if (!this.cfg.enabled) {
      this.logger.info('[rewards] награды за баллы выключены');
      return;
    }
    // Если токена для наград нет — незачем опрашивать каждые 12 секунд
    const token = this.twitch?.accessToken;
    if (!token) {
      this.logger.warn(
        '[rewards] заказ за баллы включён, но токена Twitch нет — награды не проверить. '
        + 'Настройки → Twitch → «Вставить токен» (нужно право channel:read:redemptions).',
      );
      return;
    }
    // первый проход — сразу, дальше по таймеру
    this.tick();
    const sec = Math.max(5, Number(this.cfg.pollSeconds) || 12);
    this.timer = setInterval(() => this.tick(), sec * 1000);
    this.logger.info(`[rewards] опрос наград каждые ${sec} с`);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.reward = null;
    this.baseline = 0;
  }

  /** Создать награду в канале (кнопка в панели) */
  async createReward() {
    if (!this.twitch?.connected && !this.twitch?.accessToken) {
      throw new Error('Сначала войдите в Twitch (Настройки → Вход в аккаунты)');
    }
    const reward = await this.twitch.ensureTrackReward({
      title: this.cfg.rewardTitle || 'Заказать трек',
      cost: Number(this.cfg.rewardCost) || 1000,
      prompt: 'Вставьте ссылку на трек (YouTube, Spotify, Яндекс.Музыка, ВК Музыка) или напишите название',
      // «баллы списываются сразу» = выполнено сразу, без очереди подтверждений
      skipQueue: this.cfg.skipQueue !== false,
    });
    if (!reward) throw new Error('Twitch не создал награду — проверьте права clips/redemptions и что вы партнёр/аффилиат');
    this.reward = reward;
    this.state.updateConfig({ twitchRewards: { rewardId: reward.id, rewardTitle: reward.title } });
    this.logger.info(`[rewards] награда готова: ${reward.title} (${reward.cost} баллов)`);
    return reward;
  }

  async listRewards() {
    if (!this.twitch?.accessToken) throw new Error('Сначала войдите в Twitch');
    return this.twitch.listRewards();
  }

  /** Один проход: забрать новые награды и поставить треки */
  async tick() {
    if (this.busy) return;
    if (!this.twitch?.accessToken || !this.twitch?.clientId) return;

    this.busy = true;
    try {
      // награду создаём один раз и запоминаем
      if (!this.reward?.id) {
        if (this.cfg.rewardId) {
          this.reward = { id: this.cfg.rewardId, title: this.cfg.rewardTitle };
        } else {
          // Награду не создаём и не выбираем автоматически по названию —
          // сначала пробуем по id, если он сохранён (кнопка «Использовать»).
          // Если ничего нет — говорим об этом ВСЛУХ, чтобы не выглядело как поломка.
          let list = [];
          let listErr = null;
          try {
            list = await this.twitch.listRewards();
          } catch (err) {
            listErr = err;
          }
          if (listErr) {
            this.busy = false;
            if (this.warned !== listErr.message) {
              this.warned = listErr.message;
              this.logger.warn(`[rewards] не могу прочитать награды канала: ${listErr.message}`);
            }
            return;
          }
          const wanted = String(this.cfg.rewardTitle || 'Заказать трек').toLowerCase();
          const found = list.find((r) => r.title.toLowerCase() === wanted);
          if (!found) {
            this.busy = false;
            if (this.warned !== 'not-found') {
              this.warned = 'not-found';
              this.logger.info(
                `[rewards] награды канала: ${list.length} шт. Ни одна не называется «${this.cfg.rewardTitle || 'Заказать трек'}» `
                + `(${list.map((r) => r.title).join(', ') || 'список пуст'}). `
                + 'Откройте «Баллы» → «Показать награды канала» → «Использовать» у нужной.',
              );
            }
            return;
          }
          this.reward = found;
          this.state.updateConfig({ twitchRewards: { rewardId: found.id } });
        }
      }

      // забираем и UNFULFILLED, и уже FULFILLED (награда с «Skip Queue»)
      const list = await this.twitch.newRedemptions(this.reward.id);

      // первый проход после запуска НИЧЕГО не выполняем: всё, что уже есть
      // на сервере Twitch, — это история (в т.ч. старые заказы, за которые
      // зрители давно получили трек). Запоминаем момент запуска, дальше
      // берём только то, что оформлено ПОСЛЕ него.
      // Сравнение по времени, а не по количеству: если старые заказы успеют
      // выпасть из ответа Twitch, счётчик сдвинулся бы и они «всплыли» снова.
      if (!this.baseline) {
        this.baseline = Date.now();
        for (const r of list) this.seen.add(r.id);
        this.logger.info(
          `[rewards] награда «${this.reward.title}»: в истории ${list.length} заказов, `
          + 'жду новые (старые повторно не ставлю)',
        );
        this.busy = false;
        return;
      }

      for (const r of list) {
        if (this.seen.has(r.id)) continue;
        // заказ оформлен раньше запуска программы — это история, не заказ
        const at = new Date(r.redeemed_at || 0).getTime();
        if (at && at < this.baseline) { this.seen.add(r.id); continue; }
        this.seen.add(r.id);
        await this.handleOne(r);
        if (this.seen.size > 500) this.seen = new Set([...this.seen].slice(-250));
      }
    } catch (err) {
      this.logger.warn(`[rewards] ${err.message}`);
    } finally {
      this.busy = false;
    }
  }

  async handleOne(r) {
    const user = r.user_login || r.user_name || 'зритель';
    const query = String(r.user_input || '').trim();

    if (!query) {
      // Пустой ввод: у обычной награды баллы можно вернуть, у «Skip Queue» — нет
      // (заказ уже выполнен). Раньше в этом случае программа бодро писала
      // «баллы вернул» даже когда вернуть их было нельзя.
      const skipped = String(r.status || '').toUpperCase() === 'FULFILLED';
      const refunded = skipped
        ? false
        : await this.twitch.fulfillRedemption(this.reward.id, r.id, { cancel: true });
      const text = refunded
        ? `@${user}, в награде пустая ссылка — баллы вернул`
        : skipped
          ? `@${user}, в награде пустая ссылка, а награда с «Skip Queue» — баллы верните вручную в кабинете Twitch`
          : `@${user}, в награде пустая ссылка. Баллы вернуть не смог — нужен вход с правами на награды`;
      this.logger.warn(`[rewards] ${user}: пустая ссылка (${skipped ? 'Skip Queue' : 'очередь'})`);
      this.bus.emitEvent('bot', { text, platform: 'twitch' });
      return;
    }

    // в подсказке награды видно, какой пункт выбран — не гадаем молча
    const wantsClip = this.cfg.rewardAction === 'clip';
    try {
      const track = await this.player.request({
        query,
        user: `twitch:${user}`,
        platform: 'twitch',
        via: 'reward',
        points: Number(r.reward?.cost) || 0,
        // вторая кнопка у награды может означать «клип» — тогда играем с картинкой
        asClip: wantsClip,
      });

      // если награда уже FULFILLED (Skip Queue) — закрывать нечего, и это НЕ ошибка
      const alreadyDone = String(r.status || '').toUpperCase() === 'FULFILLED';
      const ok = alreadyDone
        ? true
        : await this.twitch.fulfillRedemption(this.reward.id, r.id, { cancel: false });
      if (!ok) {
        // трек уже поставлен, но награду нельзя закрыть без channel:manage:redemptions.
        // Молчать нельзя: награда останется «в обработке» и зритель не поймёт, что с баллами.
        this.logger.warn(
          '[rewards] награда не отмечена выполненной: нужен вход через «Войти (награды)» '
          + '(право channel:manage:redemptions). Трек в очереди, баллы НЕ возвращены.',
        );
        this.bus.emitEvent('bot', {
          text: `трек от @${user} поставлен, но награду не получается закрыть — нужен вход с правами на награды`,
          platform: 'twitch',
        });
      }

      const pos = this.player.current?.id === track.id
        ? 'запускаю'
        : `в очереди (позиция ${this.player.queue.findIndex((t) => t.id === track.id) + 1})`;

      const text = `@${user}, «${track.title}» ${pos} — заказ за ${r.reward?.cost || 0} баллов канала`;
      this.bus.emitEvent('bot', { text, platform: 'twitch' });
      if (this.twitch.connected) this.twitch.sendMessage(text);
      this.logger.info(`[rewards] ${user}: ${track.title}`);
    } catch (err) {
      // не смогли поставить — вернуть баллы
      const autoFulfilled = String(r.status || '').toUpperCase() === 'FULFILLED';
      if (autoFulfilled) {
        // «Skip Queue» = баллы списаны окончательно, вернуть их может только стример.
        // Предупреждаем один раз, а не на каждый неудачный заказ.
        if (!this.cfg.skipQueueWarned) {
          this.state.updateConfig({ twitchRewards: { skipQueueWarned: true } });
          this.logger.warn(
            `[rewards] ${user}: трек не добавлен, но награда с «Skip Queue» — баллы вернуть нельзя. `
            + 'Это плата за «списываются сразу»: отключите «Skip Reward Requests Queue» у награды, '
            + 'если хотите возвращать баллы автоматически.',
          );
        }
        this.bus.emitEvent('bot', {
          text: `@${user}, не получилось добавить трек: ${err.message}. Награда с «Skip Queue» — баллы верните вручную`,
          platform: 'twitch',
        });
        return;
      }
      const cancelled = await this.twitch.fulfillRedemption(this.reward.id, r.id, { cancel: true });
      const text = cancelled
        ? `@${user}, не получилось добавить трек: ${err.message}. Баллы вернул`
        : `@${user}, не получилось добавить трек: ${err.message}. Баллы вернуть не смог — нужен вход с правами на награды`;
      this.bus.emitEvent('bot', { text, platform: 'twitch' });
      if (this.twitch.connected) this.twitch.sendMessage(text);
      this.logger.warn(`[rewards] ${user}: ${err.message}`);
    }
  }
}

module.exports = { PointsRewards };
