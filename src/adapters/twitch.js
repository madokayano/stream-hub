'use strict';
/**
 * Адаптер Twitch: чат, баллы канала, создание клипов, Helix API.
 * Работает и без OAuth (анонимный чат-ридер), но клипы/награды требуют токен.
 */
const tmi = require('tmi.js');


/** Человеческая расшифровка ошибки подключения к чату. */
function reasonOf(err) {
  const raw = String(err?.message || err?.error || err || '').trim();
  if (!raw) return 'неизвестная ошибка (проверьте токен и канал)';
  if (/Login authentication failed|Improperly formatted auth/i.test(raw)) {
    return 'Twitch не принял токен — он устарел или скопирован с лишним текстом. Получите новый токен и войдите снова';
  }
  if (/msg_channel_suspended/i.test(raw)) return 'канал заблокирован Twitch';
  if (/msg_banned/i.test(raw)) return 'аккаунт забанен на этом канале';
  if (/No response from Twitch|ETIMEDOUT|ENOTFOUND|ECONNREFUSED/i.test(raw)) {
    return 'нет связи с Twitch — проверьте интернет или VPN';
  }
  return raw;
}

class TwitchAdapter {
  constructor(bus, state, logger) {
    this.name = 'twitch';
    this.bus = bus;
    this.state = state;
    this.logger = logger;
    this.client = null;
    this.connected = false;
    this.helixUser = null;
  }

  cfg() {
    return this.state.config.twitch || {};
  }

  normalizeOauth(raw) {
    const value = String(raw || '').trim();
    if (!value) return '';
    return value.startsWith('oauth:') ? value : `oauth:${value}`;
  }

  /**
   * Права, без которых не работают награды и клипы.
   * ВАЖНО: cookie auth-token из окна «Войти» и права на чат (chat:read/chat:edit)
   * награды НЕ дают — нужны именно channel:manage:redemptions и
   * channel:read:redemptions, а их выдаёт только OAuth-приложение Twitch.
   */
  static REWARD_SCOPES = ['channel:read:redemptions', 'channel:manage:redemptions'];

  /** Есть ли у токена права на награды (по списку scopes из validate) */
  static hasRewardScopes(scopes) {
    return TwitchAdapter.REWARD_SCOPES.every((s) => (scopes || []).includes(s));
  }

  /**
   * Меняет просроченный access token на новый (если сохранён refresh token).
   * Без этого токен «жил» 60 дней и потом молча ломался: награды и клипы
   * переставали работать, а панель не понимала, почему.
   */
  async refreshAccessToken() {
    const auth = this.state.twitchAuth || {};
    if (!auth.refreshToken) return false;
    const clientId = auth.clientId || this.cfg().clientId;
    const clientSecret = this.cfg().clientSecret || auth.clientSecret;
    if (!clientId || !clientSecret) return false;

    try {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: auth.refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      });
      const res = await fetch('https://id.twitch.tv/oauth2/token', { method: 'POST', body });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.access_token) {
        // refresh истёк или отозван — нужен повторный вход
        this.logger.warn(`[twitch] токен не обновился: ${json.message || res.status}. Нужен повторный вход`);
        return false;
      }
      this.state.saveTwitchAuth({
        accessToken: json.access_token,
        refreshToken: json.refresh_token || auth.refreshToken,
        expiresAt: Date.now() + (Number(json.expires_in) || 0) * 1000,
      });
      this.logger.info('[twitch] access token обновлён автоматически');
      return true;
    } catch (err) {
      this.logger.warn(`[twitch] не смог обновить токен: ${err.message}`);
      return false;
    }
  }

  /** Истечёт ли токен в ближайшие сутки (тогда обновляем заранее) */
  get tokenExpiringSoon() {
    const exp = Number(this.state.twitchAuth?.expiresAt) || 0;
    return exp > 0 && exp - Date.now() < 24 * 60 * 60 * 1000;
  }

  identity() {
    const { username, channel } = this.cfg();
    const oauth = this.normalizeOauth(this.chatToken);
    const login = String(username || channel || '').trim().toLowerCase();
    if (login && oauth) return { username: login, password: oauth };
    return null;
  }

  async start() {
    // страховка: канал не указан, но токен есть → узнаём логин из токена
    if (!this.cfg().channel && this.chatToken) {
      try {
        const info = await this.validateToken(this.chatToken);
        if (info.ok) {
          this.state.updateConfig({ twitch: { channel: info.login, username: this.cfg().username || info.login } });
          this.logger.info(`[twitch] канал определён по токену: #${info.login}`);
        }
      } catch { /* оставим как есть */ }
    }
    const channel = String(this.cfg().channel || '').trim().toLowerCase();
    if (!this.cfg().enabled || !channel) {
      this.status('idle', channel ? 'Twitch выключен в настройках' : 'Не указан канал Twitch');
      return;
    }
    this.stop();

    const opts = {
      connection: { reconnect: true, secure: true },
      channels: [channel],
    };
    const id = this.identity();
    if (id) Object.assign(opts, { identity: id });

    this.client = new tmi.Client(opts);

    this.client.on('connected', () => {
      this.connected = true;
      this.retryCount = 0;
      const anon = !id;
      this.status('connected', `Подключён к #${channel}${anon ? ' (анонимно)' : ''}`);
      if (anon) {
        this.logger.warn(
          '[twitch] чат подключён БЕЗ входа — только чтение. Команды, отправка сообщений и награды не работают. '
          + 'Настройки → Twitch → «Вставить токен».',
        );
      }
    });
    this.client.on('error', (err) => {
      const why = reasonOf(err);
      this.logger.error(`[twitch] ошибка чата: ${why}`);
      this.status('error', `Чат: ${why}`);
    });
    this.client.on('disconnected', (reason) => {
      this.connected = false;
      this.status('disconnected', `Отключён: ${reason || 'нет связи'}`);
    });
    this.client.on('message', (_chan, tags, message, self) => {
      if (self) return;
      this.bus.emitEvent('chat', {
        platform: 'twitch',
        id: tags.id,
        user: tags['display-name'] || tags.username,
        userColor: tags.color || null,
        text: message,
        badges: Object.keys(tags.badges || {}),
        isMod: tags.mod || Boolean(tags.badges?.broadcaster) || Boolean(tags.badges?.moderator),
        isOwner: Boolean(tags.badges?.broadcaster),
        ts: Number(tags['tmi-sent-ts']) || Date.now(),
      });
    });
    this.client.on('cheer', (_chan, tags, message) => {
      const amount = Number(tags.bits) || 0;
      if (!amount) return;
      this.bus.emitEvent('donation', {
        platform: 'twitch',
        source: 'bits',
        user: tags['display-name'] || tags.username,
        amount,
        currency: 'bits',
        message: message || '',
      });
    });
    this.client.on('subscription', (_chan, user, method) => {
      this.bus.emitEvent('event', { platform: 'twitch', kind: 'sub', user, method });
    });

    // Предохранитель: tmi.js сам переподключается, плюс наш автоповтор —
    // вместе они давали десятки попыток в секунду. Не чаще раза в 15 с.
    const now = Date.now();
    if (now - (this.lastTry || 0) < 15000) {
      this.logger.info('[twitch] подключение уже идёт, подожду');
      return;
    }
    this.lastTry = now;

    this.client.connect().catch((err) => {
      const why = reasonOf(err);
      // «Unable to connect» — это не причина, а следствие. Объясняем по-человечески.
      const human = /unable to connect|ENOTFOUND|ETIMEDOUT|ECONNREFUSED/i.test(why)
        ? 'Twitch не отвечает: проверьте интернет или блокировку (VPN/anti-DPI). '
          + 'Повторю сам через минуту.'
        : why;
      this.logger.error(`[twitch] подключение не удалось: ${human}`);
      this.status('error', `Чат не подключён: ${human}`);
      // повторяем сами, чтобы не заставлять нажимать «Войти» заново
      clearTimeout(this.retryTimer);
      // 30 с, 60 с, 120 с, дальше 120 с — не долбим Twitch каждую секунду
      this.retryCount = Math.min((this.retryCount || 0) + 1, 4);
      const wait = Math.min(30000 * this.retryCount, 120000);
      this.retryTimer = setTimeout(() => {
        this.logger.info(`[twitch] повторяю подключение к чату (попытка ${this.retryCount})`);
        this.lastTry = 0;   // разрешаем новую попытку
        this.start();
      }, wait);
    });
  }

  stop() {
    // отменяем запланированный повтор, чтобы не было нескольких подключений
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.client) {
      try { this.client.disconnect(); } catch { /* ignore */ }
      this.client = null;
      this.connected = false;
    }
  }

  status(state, message) {
    this.bus.emitEvent('adapter', { platform: 'twitch', state, message });
    this.logger.info(`[twitch] ${state}: ${message}`);
  }

  /**
   * Отправка сообщения в чат. Возвращает {ok, error?} — чтобы панель показала причину.
   */
  async sendMessage(text, channelOverride) {
    const channel = String(channelOverride || this.cfg().channel || '').trim().toLowerCase();
    if (!channel) return { ok: false, error: 'Не указан канал Twitch в настройках' };
    if (!this.client || !this.connected) {
      return { ok: false, error: 'Twitch не подключён (чат offline) — нажмите «Переподключить»' };
    }
    if (!this.identity()) {
      return { ok: false, error: 'Нет OAuth-токена Twitch — войдите в блоке «Вход в Twitch»' };
    }
    try {
      await this.client.say(channel, text);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: reasonOf(err) };
    }
  }

  /** Токен владельца канала: сначала OAuth-вход, потом поле «токен канала». */
  get accessToken() {
    const raw = this.state.twitchAuth.accessToken
      || this.cfg().userOauth || this.cfg().oauth || '';
    // ВАЖНО: токен мог сохраниться как «oauth:xxx» или «Bearer xxx».
    // Helix принимает только чистый токен — из-за этого был Helix 401.
    return String(raw).replace(/^oauth:/i, '').replace(/^bearer\s+/i, '').trim();
  }

  /**
   * Токен для чата.
   * ВАЖНО: это НЕ то же самое, что токен для наград (Helix).
   * Если пользователь вошёл кнопкой, сюда попадает cookie-токен — его прав
   * хватает на чат. Для наград нужен отдельный токен с
   * channel:read:redemptions, он хранится в twitchAuth через «Вставить токен».
   */
  get chatToken() {
    return this.cfg().oauth || this.cfg().userOauth || this.state.twitchAuth.accessToken || '';
  }

  /**
   * Проверка токена через id.twitch.tv/oauth2/validate.
   * Client ID не нужен — работает и без OAuth-приложения.
   */
  async validateToken(token) {
    const clean = String(token || '').replace(/^oauth:/, '').trim();
    if (!clean) return { ok: false, error: 'Пустой токен' };
    const res = await fetch('https://id.twitch.tv/oauth2/validate', {
      headers: { Authorization: `OAuth ${clean}` },
    });
    if (!res.ok) {
      return { ok: false, error: 'Токен недействителен или истёк — сгенерируйте новый' };
    }
    const json = await res.json();
    return {
      ok: true,
      login: json.login,
      userId: json.user_id,
      clientId: json.client_id,
      scopes: json.scopes || [],
      expiresIn: json.expires_in,
    };
  }

  // ── Helix: клипы и профиль канала ─────────────────────────────────────────
  get clientId() {
    return this.state.twitchAuth.clientId || this.cfg().clientId || '';
  }

  get userId() {
    return this.state.twitchAuth.userId || '';
  }

  /**
   * Убеждаемся, что знаем Client-Id и ID канала.
   * Если они не сохранились (например, файл данных перенесли), спрашиваем
   * у Twitch по самому токену — без этого Helix отвечает 401.
   */
  async ensureIdentity() {
    if (this.clientId && this.state.twitchAuth.userId) return true;
    const token = this.accessToken;
    if (!token) return false;
    try {
      const info = await this.validateToken(token);
      if (!info.ok) return false;
      this.state.saveTwitchAuth({
        accessToken: token,
        clientId: info.clientId || this.clientId,
        userId: info.userId || '',
        login: info.login || '',
      });
      if (info.clientId && !this.cfg().clientId) {
        this.state.updateConfig({ twitch: { clientId: info.clientId } });
      }
      this.logger.info(`[twitch] определён Client-Id по токену (${info.login})`);
      return true;
    } catch { return false; }
  }

  async helix(pathname, { method = 'GET', body, query } = {}) {
    await this.ensureIdentity();
    if (!this.accessToken || !this.clientId) throw new Error('Нет OAuth-токена Twitch (нужен вход через Twitch)');

    // токен истекает — обновляем заранее, не дожидаясь 401
    if (this.tokenExpiringSoon) await this.refreshAccessToken();

    const url = new URL(`https://api.twitch.tv/helix/${pathname}`);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined) url.searchParams.set(k, v);

    const call = (token) => fetch(url, {
      method,
      headers: {
        'Client-Id': this.clientId,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    let res = await call(this.accessToken);
    // 401 = токен просрочен. Если есть refresh token — меняем и повторяем один раз.
    if (res.status === 401 && await this.refreshAccessToken()) {
      res = await call(this.accessToken);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = json.message || json.error || '';
      let text;
      if (res.status === 401) {
        text = 'Twitch не принял токен (401). Войдите в Twitch заново — Настройки → Вход в аккаунты';
      } else if (res.status === 403) {
        // самая частая причина: токен из окна входа (cookie) — у него нет прав на награды
        text = 'У токена нет прав на награды (403). Нужен вход через «Войти (награды)» — '
          + 'права channel:read:redemptions + channel:manage:redemptions. '
          + 'Обычная кнопка «Войти» даёт только права на чат.';
      } else if (res.status === 404) {
        text = `Twitch не нашёл данные (404) в ${pathname}. `
          + 'Обычно это значит: канал не партнёр/аффилиат, либо неверно определён канал';
      } else {
        text = `Helix ${res.status}${detail ? `: ${detail}` : ''} (${pathname})`;
      }
      const err = new Error(text);
      err.helixPath = pathname;
      err.status = res.status;
      // 401 — токен просрочен/неверный, 403 — у токена нет прав (награды!)
      err.needsRelogin = res.status === 401 || res.status === 403;
      throw err;
    }
    return json;
  }


  // ── Награды за баллы канала (Channel Points) ─────────────────────────────
  /**
   * Создаёт (или находит) награду «Заказать трек» в канале.
   * Зритель нажимает её в чате Twitch — и трек заказывается за баллы канала.
   * Команды !sr при этом не нужны.
   */
  /**
   * Пошаговая проверка «почему не создаётся награда».
   * Возвращает список шагов с результатом каждого — видно, где именно ломается.
   */
  async diagnoseRewards() {
    const steps = [];
    const add = (name, ok, text) => steps.push({ шаг: name, успех: Boolean(ok), текст: text });

    const token = this.accessToken;
    add('токен есть', Boolean(token), token ? `длина ${token.length}, начинается на ${token.slice(0, 4)}…` : 'не вошли в Twitch');
    if (!token) return steps;

    const info = await this.validateToken(token);
    add('токен принят Twitch', info.ok, info.ok ? `канал ${info.login} (id ${info.userId})` : (info.error || 'не принят'));
    if (!info.ok) return steps;

    add('право на награды', (info.scopes || []).includes('channel:read:redemptions'),
      (info.scopes || []).includes('channel:read:redemptions')
        ? 'есть channel:read:redemptions'
        : `нет права channel:read:redemptions. Сейчас выданы: ${(info.scopes || []).join(', ') || 'никаких'}`);

    // главное отличие 404 от 403: 404 = канал не аффилиат/не найден, 403 = нет права
    let reach = null;
    try {
      const r = await this.helix('channel_points/custom_rewards', { query: { broadcaster_id: info.userId } });
      reach = { ok: true, count: (r.data || []).length };
      add('канал даёт награды', true, `наград в канале: ${reach.count}`);
    } catch (err) {
      add('канал даёт награды', false, err.message);
    }
    return steps;
  }

  async ensureTrackReward({ title = 'Заказать трек', cost = 1000, prompt, skipQueue = true } = {}) {
    const user = await this.resolveBroadcaster();
    const list = await this.helix('channel_points/custom_rewards', {
      query: { broadcaster_id: user.id },
    });
    const existing = (list.data || []).find((r) => r.title.toLowerCase() === String(title).toLowerCase());
    if (existing) {
      // обновим цену, текст и режим «списывать сразу», если изменились в настройках
      const patch = {};
      if (Number(existing.cost) !== Number(cost)) {
        patch.cost = Number(cost);
        patch.prompt = prompt || existing.prompt;
        patch.is_enabled = true;
      }
      if (Boolean(existing.should_redemptions_skip_request_queue) !== Boolean(skipQueue)) {
        patch.should_redemptions_skip_request_queue = Boolean(skipQueue);
      }
      if (Object.keys(patch).length) {
        // .catch: награда из кабинета Twitch не обновляется — но заказ работает и так
        await this.helix('channel_points/custom_rewards', {
          method: 'PATCH',
          query: { broadcaster_id: user.id, id: existing.id },
          body: patch,
        }).catch((err) => this.logger.warn(`[twitch] награду не удалось обновить: ${err.message}`));
      }
      return existing;
    }
    const created = await this.helix('channel_points/custom_rewards', {
      method: 'POST',
      query: { broadcaster_id: user.id },
      body: {
        title: String(title).slice(0, 45),
        cost: Math.max(1, Number(cost) || 1000),
        prompt: prompt || 'Ссылка на трек (YouTube, Яндекс, Spotify, ВК) или название',
        is_enabled: true,
        is_user_input_required: true,
        should_redemptions_skip_request_queue: Boolean(skipQueue),
      },
    });
    return created?.data?.[0] || null;
  }

  /** Список наград канала — для панели */
  /**
   * Проверка, что токен живой и у него есть права на награды.
   * Возвращает понятный ответ вместо технической ошибки Helix.
   */
  async checkRewardsAccess() {
    if (!this.accessToken) {
      return { ok: false, reason: 'no_login', text: 'Не вошли в Twitch — нажмите «Войти» в Настройках' };
    }
    try {
      await this.helix('users');
    } catch (err) {
      if (err.needsRelogin) {
        return { ok: false, reason: 'bad_token', text: 'Токен Twitch не принят — войдите в Twitch заново' };
      }
      return { ok: false, reason: 'error', text: err.message };
    }
    try {
      const list = await this.listRewards();
      return { ok: true, rewards: list, text: `Права на награды есть. Наград в канале: ${list.length}` };
    } catch (err) {
      if (err.status === 403 || /scope|missing|permission/i.test(err.message)) {
        return {
          ok: false,
          reason: 'no_scope',
          text: 'У токена нет права «channel:read:redemptions». Войдите в Twitch заново — в 1.3.3 право запрашивается. Если не поможет, скачайте журнал.',
        };
      }
      if (/affiliate|partner|not available/i.test(err.message)) {
        return { ok: false, reason: 'not_affiliate', text: 'Twitch не даёт награды этому аккаунту — нужен статус аффилиата' };
      }
      return { ok: false, reason: 'error', text: err.message };
    }
  }

  /**
   * Награда с «Skip Reward Requests Queue» — баллы списываются сразу,
   * подтверждать вручную не нужно.
   *
   * Включить/выключить это у УЖЕ существующей награды может только тот
   * Client-Id, который её создал. Награду, созданную в кабинете Twitch,
   * обновить нельзя — для неё отдаём понятный отказ, а не 403 из глубины.
   */
  async setSkipQueue(rewardId, value = true, { reward = null } = {}) {
    const user = await this.resolveBroadcaster();
    // узнать текущее состояние, чтобы не дёргать Twitch зря
    let current = reward;
    if (!current) {
      const list = await this.listRewards();
      current = list.find((r) => String(r.id) === String(rewardId)) || null;
    }
    if (!current) throw new Error('Награда не найдена в канале — обновите список наград');
    if (Boolean(current.should_redemptions_skip_request_queue) === Boolean(value)) {
      return { reward: current, changed: false, skipQueue: Boolean(value) };
    }
    try {
      const json = await this.helix('channel_points/custom_rewards', {
        method: 'PATCH',
        query: { broadcaster_id: user.id, id: rewardId },
        body: { should_redemptions_skip_request_queue: Boolean(value) },
      });
      return { reward: json.data?.[0] || current, changed: true, skipQueue: Boolean(value) };
    } catch (err) {
      if (err.status === 403 || err.status === 401) {
        const e = new Error(
          'Twitch не дал включить «баллы списываются сразу»: награду создал не этот Client-Id '
          + '(например, она создана в кабинете Twitch) либо у токена нет права '
          + 'channel:manage:redemptions. Включите галочку «Skip Reward Requests Queue» '
          + 'в кабинете канала вручную — программа будет работать и так.',
        );
        e.needsManageScope = true;
        throw e;
      }
      if (err.status === 404) {
        throw new Error(
          'Twitch не знает такую награду для этого приложения (404). '
          + 'Скорее всего, награда создана в кабинете Twitch — её нельзя менять из программы. '
          + 'Включите «Skip Reward Requests Queue» в кабинете вручную.',
        );
      }
      throw err;
    }
  }

  async listRewards() {
    const user = await this.resolveBroadcaster();
    const json = await this.helix('channel_points/custom_rewards', { query: { broadcaster_id: user.id } });
    return json.data || [];
  }

  /**
   * Забрать НЕВЫПОЛНЕННЫЕ награды (redemptions со статусом UNFULFILLED).
   * Вызывается по таймеру: так работает заказ без команд и без вебхуков.
   */
  async pendingRedemptions(rewardId, status = 'UNFULFILLED') {
    const user = await this.resolveBroadcaster();
    const json = await this.helix('channel_points/custom_rewards/redemptions', {
      query: {
        broadcaster_id: user.id,
        reward_id: rewardId,
        status,
        first: '20',
      },
    });
    return json.data || [];
  }

  /**
   * Новые заказы независимо от того, как устроена награда.
   *
   * Зачем: награда с галочкой «Skip Reward Requests Queue» получает статус
   * FULFILLED СРАЗУ — подтверждать вручную ничего не нужно, но запрос
   * «покажи UNFULFILLED» её не вернёт. Раньше опрашивался только UNFULFILLED,
   * поэтому при такой награде заказы терялись все до одного.
   */
  async newRedemptions(rewardId) {
    const [pending, fulfilled] = await Promise.all([
      this.pendingRedemptions(rewardId, 'UNFULFILLED').catch(() => []),
      this.pendingRedemptions(rewardId, 'FULFILLED').catch(() => []),
    ]);
    return [...pending, ...fulfilled].sort(
      (a, b) => new Date(a.redeemed_at || 0) - new Date(b.redeemed_at || 0),
    );
  }

  /** Отметить награду выполненной (или отменить и вернуть баллы) */
  async fulfillRedemption(rewardId, redemptionId, { cancel = false } = {}) {
    const user = await this.resolveBroadcaster();
    try {
      await this.helix('channel_points/custom_rewards/redemptions', {
        method: 'PATCH',
        query: { broadcaster_id: user.id, reward_id: rewardId, id: redemptionId },
        body: { status: cancel ? 'CANCELED' : 'FULFILLED' },
      });
      return true;
    } catch { return false; }
  }

  /**
   * Свой канал. ВАЖНО: сначала пробуем по ID из токена — он всегда наш.
   * Логин из настроек может быть с опечаткой (например madoka_yano вместо
   * madokayano) — именно из-за этого был «Helix 404».
   */
  async resolveBroadcaster() {
    if (this.helixUser) return this.helixUser;
    await this.ensureIdentity();
    const ownId = this.state.twitchAuth.userId || '';
    const channel = String(this.cfg().channel || '').trim().toLowerCase().replace(/^#/, '');

    // ── 1. По логину из настроек (самый частый случай) ───────────────────
    // ВАЖНО: раньше первым шёл userId из токена, и если токен был от другого
    // аккаунта (или старый), награды запрашивались не у того канала.
    if (channel) {
      const viaLogin = await this.helix('users', { query: { login: channel } }).catch(() => null);
      if (viaLogin?.data?.[0]) {

        // ловушка: токен не даёт доступ к наградам чужого канала
        if (ownId && String(viaLogin.data[0].id) !== String(ownId)) {
          this.logger.warn(
            `[twitch] канал в настройках «${channel}», но токен выдан для другого аккаунта. `
            + 'Награды за баллы будут недоступны — войдите токеном именно этого канала.',
          );
          this.channelMismatch = true;
        }
        return (this.helixUser = viaLogin.data[0]);
      }
    }

    // ── 2. По userId из токена (если канал в настройках пуст) ────────────
    if (ownId) {
      const viaId = await this.helix('users', { query: { id: ownId } }).catch(() => null);
      if (viaId?.data?.[0]) return (this.helixUser = viaId.data[0]);
    }

    // ── 3. Понятная причина, ПО КАКОМУ шагу упало ───────────────────────
    const hasToken = Boolean(this.accessToken);
    const hasClient = Boolean(this.clientId);
    if (!hasToken) {
      throw new Error('Нет токена Twitch. Настройки → «Вставить токен».');
    }
    if (!hasClient) {
      throw new Error('Twitch не сообщил Client-Id по токену. Скопируйте токен заново.');
    }
    if (channel) {
      throw new Error(
        `Twitch не нашёл канал «${channel}». Проверьте написание логина в настройках — `
        + `это должно быть имя из адреса twitch.tv/<логин>, без пробелов. Сейчас в отладке: `
        + `токен ${ownId ? 'есть' : 'без userId'}, канал «${channel}».`,
      );
    }
    throw new Error('Не указан канал Twitch. Впишите логин в Настройки → Twitch → Канал.');
  }

  async createClip({ withDelay = false } = {}) {
    const user = await this.resolveBroadcaster();
    const json = await this.helix('clips', {
      method: 'POST',
      query: { broadcaster_id: user.id, has_delay: withDelay ? 'true' : 'false' },
    });
    const clip = json?.data?.[0];
    if (!clip) throw new Error('Twitch не вернул клип (проверьте, что стрим идёт и есть права)');
    return {
      id: clip.id,
      url: clip.edit_url ? clip.edit_url.replace('/edit', '') : `https://clips.twitch.tv/${clip.id}`,
      editUrl: clip.edit_url,
      platform: 'twitch',
      title: clip.id,
    };
  }

  async getClip(id) {
    const json = await this.helix('clips', { query: { id } });
    const clip = json?.data?.[0];
    if (!clip) throw new Error('Клип не найден');
    return {
      id: clip.id,
      url: clip.url,
      thumbnail: clip.thumbnail_url,
      duration: clip.duration,
      title: clip.title,
      author: clip.creator_name,
      platform: 'twitch',
    };
  }
}

module.exports = { TwitchAdapter };
