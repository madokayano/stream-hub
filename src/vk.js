'use strict';
/**
 * ВКонтакте: узнать РЕАЛЬНОЕ название трека по ссылке вида
 *   https://vk.com/audio-2001370911_36370911
 *   https://vk.com/audio2001913224_128913224
 *   https://music.vk.com/audio-2001370911_36370911
 *
 * Почему это вообще нужно.
 * В ссылке ВК нет названия трека — только два числа (владелец и id записи).
 * Раньше программа брала «хвост» адреса и пыталась искать по нему на YouTube,
 * отсюда и сообщение «не нашли audio 1091469124». Название можно получить
 * только у самого ВК, а для этого нужен вход — куки браузера.
 *
 * Как это работает (без пароля и без сторонних приложений):
 *   1) берём куки `p` (домен login.vk.ru) и `remixsid` (домен vk.ru),
 *      которые программа забирает из окна входа «ВКонтакте»;
 *   2) меняем их на короткий токен веб-клиента: POST login.vk.ru/?act=web_token;
 *   3) спрашиваем audio.getById и получаем artist / title / duration / ссылку.
 *
 * Официального способа получить такой токен нет — это тот же путь, которым
 * ходит сам веб-плеер ВК. Он рабочий, но недокументированный: если ВК его
 * прикроет, трек всё равно закажется — программа откатится на поиск по
 * названию, которое вы впишете руками.
 */

/** Клиент веб-плеера ВК — под ним выдаётся токен и идут запросы. */
const VK_WEB_CLIENT_ID = '6287487';
const VK_API_BASE = 'https://api.vk.ru/method/';
const VK_API_VERSION = '5.282';
const VK_LOGIN_URL = 'https://login.vk.ru/?act=web_token';
const VK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:153.0) Gecko/20100101 Firefox/153.0';

/** Пары «владелец_id» из ссылки. Возвращает null, если это не ссылка на трек. */
function parseAudioLink(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch { return null; }
  const host = url.hostname.replace(/^www\.|^m\./i, '').toLowerCase();
  if (!/^(vk\.com|vk\.ru|vkontakte\.ru|music\.vk\.com)$/.test(host)) return null;

  // путь: /audio-2001370911_36370911 или /audio2001913224_128913224
  const fromPath = url.pathname.match(/\/audio(-?\d+)_(\d+)/i);
  if (fromPath) return { ownerId: fromPath[1], audioId: fromPath[2], apiId: `${fromPath[1]}_${fromPath[2]}` };

  // режим плеера: /audio?act=play&audio=2001913224_128913224
  const fromQuery = String(url.searchParams.get('audio') || '').match(/^(-?\d+)_(\d+)$/);
  if (fromQuery) return { ownerId: fromQuery[1], audioId: fromQuery[2], apiId: `${fromQuery[1]}_${fromQuery[2]}` };

  // /audios2001913224 (список треков пользователя) или просто /audio123
  return null;
}

/** Это ссылка ВК, но в ней только числовой id — названия нет. */
function looksLikeAudioId(input) {
  return /(?:^|\/)audio-?\d+(_\d+)?\/?$/i.test(String(input || '').trim());
}

/** Из кучи кук достаём те две, без которых ВК не даёт токен. */
function pickCookies(raw) {
  const out = {};
  for (const part of String(raw || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (!name) continue;
    out[name] = value;
  }
  return out;
}

/**
 * Куки браузера → токен веб-клиента.
 * Нужны и `p` (login.vk.ru), и одна из сессионных (remixsid / remixnsid / remixdsid).
 */
async function exchangeToken({ p, remixsid, cookie }, { timeout = 15000 } = {}) {
  const jar = { ...pickCookies(cookie), ...(p ? { p } : {}), ...(remixsid ? { remixsid } : {}) };
  const session = jar.remixsid || jar.remixnsid || jar.remixdsid || '';
  if (!session) return { ok: false, error: 'Нет куки сессии ВК (remixsid) — войдите заново' };
  if (!jar.p) return { ok: false, error: 'Нет куки p (домен login.vk.ru) — войдите заново' };

  const header = `p=${jar.p}; remixsid=${session}`;
  const body = new URLSearchParams({ version: '1', app_id: VK_WEB_CLIENT_ID });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(VK_LOGIN_URL, {
      method: 'POST',
      headers: {
        'User-Agent': VK_UA,
        Accept: '*/*',
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://vk.ru',
        Referer: 'https://vk.ru/',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: header,
      },
      body,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ответ не JSON — разберём текст */ }
    if (json?.data?.access_token) {
      return { ok: true, token: json.data.access_token, expires: Number(json.data.expires) || 0 };
    }
    const why = json?.error_info || json?.error || (text || '').slice(0, 120);
    return {
      ok: false,
      error: /unauthorized/i.test(String(why))
        ? 'ВК не принял куки (unauthorized) — войдите заново, в окне «ВКонтакте»'
        : `ВК не выдал токен: ${why || 'без ответа'}`,
    };
  } catch (err) {
    return { ok: false, error: `ВК не ответил: ${err.name === 'AbortError' ? 'таймаут' : err.message}` };
  } finally {
    clearTimeout(timer);
  }
}

/** audio.getById → { artist, title, duration, url } */
async function audioById(apiId, token, { timeout = 15000 } = {}) {
  const query = new URLSearchParams({
    v: VK_API_VERSION,
    access_token: token,
    audios: apiId,
    lang: 'ru',
    client_id: VK_WEB_CLIENT_ID,
  });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(`${VK_API_BASE}audio.getById?${query}`, {
      method: 'POST',
      headers: {
        'User-Agent': VK_UA,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ audios: apiId }),
      signal: ctrl.signal,
    });
    const json = await res.json().catch(() => null);
    if (json?.error) {
      const msg = json.error.error_msg || 'ошибка ВК';
      const code = Number(json.error.error_code);
      const hint = code === 5
        ? 'токен ВК не принят'
        : code === 6
          ? 'ВК ограничил частоту запросов — попробуйте через минуту'
          : code === 15 || code === 100
            ? 'трек удалён или закрыт настройками приватности'
            : msg;
      return { ok: false, error: hint };
    }
    const item = Array.isArray(json?.response) ? json.response[0] : json?.response;
    if (!item) return { ok: false, error: 'ВК не вернул этот трек (возможно, он удалён)' };
    return {
      ok: true,
      artist: item.artist || null,
      title: item.title || null,
      duration: Number(item.duration) || null,
      url: item.url || null,
    };
  } catch (err) {
    return { ok: false, error: `ВК не ответил: ${err.name === 'AbortError' ? 'таймаут' : err.message}` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * ВК отдаёт HLS-плейлист (index.m3u8), а браузер OBS такое не играет.
 * Рядом с плейлистом лежит тот же mp3 — просто другой путь. Пробуем
 * получить обычный mp3; если ссылка не того вида, возвращаем пусто.
 */
function mp3Candidates(url) {
  const src = String(url || '');
  if (!/index\.m3u8/i.test(src)) return /\.mp3(\?|$)/i.test(src) ? [src] : [];
  const [base, ...restQuery] = src.split('?');
  const query = restQuery.length ? `?${restQuery.join('?')}` : '';
  const out = [];
  const audios = base.replace(/^(.+?)\/[^/]+\/audios\/([^/]+)\/.+$/, '$1/audios/$2.mp3');
  if (audios !== base) out.push(audios);
  const plain = base.replace(/^(.+?)\/(p\d+)\/[^/]+\/([^/]+)\/.+$/, '$1/$2/$3.mp3');
  if (plain !== base && !out.includes(plain)) out.push(plain);
  return out.length ? [out[0] + query, ...out.slice(1)] : [];
}

/** Ссылка на mp3 действительно живая и отдаёт звук? */
async function verifyAudioUrl(url, { timeout = 10000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': VK_UA, Range: 'bytes=0-1023', Accept: '*/*' },
      signal: ctrl.signal,
    });
    if (!res.ok && res.status !== 206) return false;
    const type = String(res.headers.get('content-type') || '').toLowerCase();
    const len = Number(res.headers.get('content-length') || 0);
    try { await res.arrayBuffer(); } catch { /* тело не важно */ }
    // ВК на «просроченную» ссылку отвечает html-страницей, а не звуком
    return /audio|octet-stream|mpeg/i.test(type) && len !== 0 ? true : /audio|octet-stream/i.test(type);
  } catch { return false; } finally { clearTimeout(timer); }
}

class VkClient {
  constructor(state, logger) {
    this.state = state;
    this.logger = logger;
    this.token = '';
    this.expires = 0;
    this.cache = new Map(); // apiId → { at, info }
  }

  get cfg() {
    return this.state.config.vk || {};
  }

  /** Куки, сохранённые окном входа «ВКонтакте» */
  credentials() {
    const c = this.cfg;
    const jar = pickCookies(c.cookie);
    const p = c.p || jar.p || '';
    const remixsid = c.remixsid || jar.remixsid || jar.remixnsid || jar.remixdsid || '';
    return { p, remixsid, cookie: c.cookie || '' };
  }

  get hasLogin() {
    const { p, remixsid } = this.credentials();
    return Boolean(p && remixsid);
  }

  /** Проверка сохранённых кук — для кнопки входа и диагностики */
  async checkLogin() {
    if (!this.hasLogin) {
      return { ok: false, error: 'ВКонтакте не подключён: нет кук p и remixsid' };
    }
    const token = await this.ensureToken();
    if (!token.ok) return token;
    return { ok: true, token: token.token };
  }

  async ensureToken(force = false) {
    const now = Math.floor(Date.now() / 1000);
    if (!force && this.token && this.expires - now > 120) return { ok: true, token: this.token };
    const got = await exchangeToken(this.credentials());
    if (!got.ok) return got;
    this.token = got.token;
    this.expires = got.expires;
    return { ok: true, token: this.token };
  }

  /**
   * Главное: по ссылке ВК вернуть настоящее название.
   * Возвращает { ok, artist, title, duration, streamUrl, note }.
   * streamUrl заполняется, только если удалось добыть живой mp3 (тогда трек
   * играет прямо из ВК, без поиска на YouTube).
   */
  async lookup(url) {
    const parsed = parseAudioLink(url);
    if (!parsed) {
      return {
        ok: false,
        error: 'Это ссылка ВК, но в ней нет номера трека. Откройте трек в ВК Музыке и нажмите '
          + '«Поделиться → Скопировать ссылку» — в ней будет audio<владелец>_<номер>. '
          + 'Или напишите «исполнитель — название».',
      };
    }

    // одинаковые ссылки в течение часа не дёргают ВК повторно
    const hit = this.cache.get(parsed.apiId);
    if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.info;

    let info;
    if (!this.hasLogin) {
      info = {
        ok: false,
        needsLogin: true,
        error: 'Чтобы узнать название трека ВК, нужно один раз войти во «ВКонтакте»: '
          + 'Настройки → Вход в аккаунты → «Войти» у строки «ВКонтакте». '
          + 'Без входа в ссылке есть только номер записи (audio1091469124), а названия нет.',
      };
      return info;
    }

    const token = await this.ensureToken();
    if (!token.ok) {
      // токен протух или ВК его не дал — стираем и попробуем ещё раз один раз
      this.token = '';
      const again = await this.ensureToken(true);
      if (!again.ok) return { ok: false, needsLogin: true, error: again.error };
      token.token = again.token;
    }

    const audio = await audioById(parsed.apiId, token.token);
    if (!audio.ok) {
      this.logger.warn(`[vk] ${parsed.apiId}: ${audio.error}`);
      return { ok: false, error: audio.error };
    }

    let streamUrl = null;
    let note = 'название из ВК, звук — с YouTube';
    if (audio.url) {
      for (const candidate of mp3Candidates(audio.url)) {
        if (await verifyAudioUrl(candidate)) {
          streamUrl = candidate;
          note = 'играет напрямую из ВК Музыки';
          break;
        }
      }
      if (!streamUrl) this.logger.info(`[vk] ${parsed.apiId}: прямой файл ВК не отдался — ищу на YouTube`);
    }

    info = {
      ok: true,
      artist: audio.artist,
      title: audio.title,
      duration: audio.duration,
      streamUrl,
      note,
    };
    this.cache.set(parsed.apiId, { at: Date.now(), info });
    return info;
  }

  /** «H8.HOOD — Под треку Муцураева» → запрос для поиска */
  static searchQuery(info) {
    return [info.artist, info.title].filter(Boolean).join(' — ').trim();
  }
}

module.exports = { VkClient, parseAudioLink, looksLikeAudioId, exchangeToken, mp3Candidates };
