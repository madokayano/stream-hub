'use strict';
/**
 * Резолвер треков из любых источников.
 *
 * Поддерживается:
 *  • YouTube (watch, youtu.be, shorts, music.youtube)  — ссылка/поиск
 *  • SoundCloud                                        — ссылка
 *  • Прямые аудио/видео файлы (.mp3, .ogg, .m4a, .wav, .flac, .mp4, .webm)
 *  • Локальная папка с музыкой (поиск по имени файла)
 *  • Всё остальное → yt-dlp (если установлен): Bandcamp, Vimeo, VK, Rutube, Boosty…
 *
 * Два режима воспроизведения:
 *  • stream — yt-dlp вытащил прямой аудиопоток, сервер раздаёт его как /api/tracks/:id/stream (лучший вариант)
 *  • embed  — без yt-dlp отдаём iframe-плеер (YouTube / SoundCloud widget)
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { VkClient, parseAudioLink } = require('./vk');

const AUDIO_EXT = ['.mp3', '.ogg', '.oga', '.m4a', '.aac', '.wav', '.flac', '.opus', '.mp4', '.webm'];
const URL_RE = /https?:\/\/[^\s<>"']+/gi;

function which(bin) {
  return new Promise((resolve) => {
    execFile(process.platform === 'win32' ? 'where' : 'which', [bin], (err, stdout) => {
      resolve(err ? null : stdout.split(/\r?\n/)[0].trim());
    });
  });
}

function run(bin, args, timeout = 45000) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 1024 * 1024 * 20 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message || '').split('\n')[0] || 'ошибка yt-dlp'));
      resolve(stdout);
    });
  });
}

class Resolver {
  constructor(state, logger) {
    this.state = state;
    this.logger = logger;
    this.ytdlp = null;
    this.checked = false;
    this.vk = new VkClient(state, logger);
  }

  async detectYtdlp() {
    if (this.checked) return this.ytdlp;
    this.checked = true;
    const custom = this.state.config.tracks.ytdlpPath;
    if (custom && fs.existsSync(custom)) { this.ytdlp = custom; return this.ytdlp; }
    for (const bin of ['yt-dlp', 'yt-dlp.exe', 'youtube-dl']) {
      const found = await which(bin);
      if (found) { this.ytdlp = found; break; }
    }
    // python -m yt_dlp
    if (!this.ytdlp) {
      const py = await which('python');
      if (py) {
        try { await run(py, ['-m', 'yt_dlp', '--version'], 8000); this.ytdlp = `${py} -m yt_dlp`; } catch { /* нет */ }
      }
    }
    this.logger.info(this.ytdlp ? `[tracks] yt-dlp: ${this.ytdlp}` : '[tracks] yt-dlp не найден — режим embed');
    return this.ytdlp;
  }

  /** Первая ссылка из текста сообщения */
  static extractUrl(text) {
    const found = String(text || '').match(URL_RE);
    return found ? found[0].replace(/[),.!]+$/, '') : null;
  }

  static isAudioFile(url) {
    try {
      const ext = path.extname(new URL(url).pathname).toLowerCase();
      return AUDIO_EXT.includes(ext);
    } catch { return false; }
  }

  static youtubeId(url) {
    try {
      const u = new URL(url);
      if (/(^|\.)youtu\.be$/.test(u.hostname)) return u.pathname.slice(1).split('/')[0] || null;
      if (/(^|\.)youtube\.com$/.test(u.hostname)) {
        if (u.searchParams.get('v')) return u.searchParams.get('v');
        const m = u.pathname.match(/\/(shorts|embed|live)\/([\w-]{6,})/);
        if (m) return m[2];
      }
    } catch { /* ignore */ }
    return null;
  }

  classify(url) {
    if (!url) return 'text';
    if (Resolver.isAudioFile(url)) return 'file';

    // — стриминговые сервисы —
    if (Resolver.youtubeId(url) || /music\.youtube\.com/i.test(url)) return 'youtube';
    if (/soundcloud\.com/i.test(url)) return 'soundcloud';
    if (/open\.spotify\.com|spotify\.link/i.test(url)) return 'spotify';
    if (/music\.yandex\.(ru|com)|yandex\.ru\/music/i.test(url)) return 'yandex';
    // ВК Музыка: vk.com/audio, music.vk.com, плюс режим плеера vk.com/audio?act=...&audio=...
    // и короткие адреса вида vk.com/audio2001913224_128913224
    // ссылка именно на запись (audio-2001370911_36370911) — всегда ВК
    if (parseAudioLink(url)) return 'vk';
    if (/vk\.(com|ru)\//i.test(url) && /audio|music|act=play/i.test(url)) return 'vk';
    if (/vkmusic|music\.vk\.com/i.test(url)) return 'vk';
    if (/deezer\.com|music\.apple\.com|tidal\.com/i.test(url)) return 'other';
    if (/^(?!https?:)/i.test(url)) return 'file';
    return 'other';
  }

  /** Путь к локальному файлу → URL, который умеет играть браузер (/media/...) */
  localPlayUrl(filePath) {
    const folder = this.state.config.tracks.localFolder;
    if (folder && String(filePath).startsWith(folder)) {
      const rel = path.relative(folder, filePath).split(path.sep).map(encodeURIComponent).join('/');
      return `/media/${rel}`;
    }
    return `/media/${encodeURIComponent(path.basename(filePath))}`;
  }

  /** Локальный поиск по папке с музыкой */
  searchLocal(query) {
    const folder = this.state.config.tracks.localFolder;
    if (!folder || !fs.existsSync(folder)) return null;
    const needle = String(query || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
    if (!needle) return null;
    const files = fs.readdirSync(folder, { recursive: true })
      .filter((f) => [...AUDIO_EXT, '.mp4', '.mkv', '.webm', '.mov', '.m4v'].includes(path.extname(String(f)).toLowerCase()))
      .map((f) => String(f));
    const words = needle.split(/\s+/).filter(Boolean);
    let best = null;
    let bestScore = 0;
    for (const f of files) {
      const low = f.toLowerCase();
      const score = words.reduce((acc, w) => acc + (low.includes(w) ? 1 : 0), 0);
      if (score > bestScore) { bestScore = score; best = f; }
    }
    return best && bestScore > 0 ? path.join(folder, best) : null;
  }

  /**
   * Главный вход. query — ссылка или текстовый поиск.
   * Возвращает {ok, kind, url, title, duration, thumb, streamUrl, embedUrl, source, note}
   */
  /**
   * yt-dlp требует cookies, иначе YouTube отвечает
   * «Sign in to confirm you're not a bot» и видео не играет.
   * Cookies берём из окна входа в YouTube (кнопка «Войти») и пишем в файл
   * в формате Netscape, который понимает yt-dlp.
   */
  cookiesFile(provider = 'youtube') {
    const raw = String(
      provider === 'yandex'
        ? (this.state.config.yandex?.cookie || '')
        : (this.state.config.youtube?.cookie || ''),
    ).trim();
    if (!raw) return null;
    const domains = provider === 'yandex'
      ? ['.yandex.ru', '.yandex.com', '.music.yandex.ru']
      : ['.youtube.com', '.google.com'];
    const fileName = provider === 'yandex' ? 'yandex-cookies.txt' : 'yt-cookies.txt';
    try {
      const { DATA_DIR } = require('./state');
      const file = path.join(DATA_DIR, fileName);
      const lines = ['# Netscape HTTP Cookie File', '# создано Stream Hub'];
      for (const part of raw.split(';')) {
        const idx = part.indexOf('=');
        if (idx < 0) continue;
        const name = part.slice(0, idx).trim();
        const value = part.slice(idx + 1).trim();
        if (!name) continue;
        lines.push(['.youtube.com', 'TRUE', '/', 'TRUE', '1893456000', name, value].join('	'));
        lines.push(['.google.com', 'TRUE', '/', 'TRUE', '1893456000', name, value].join('	'));
      }
      fs.writeFileSync(file, lines.join('\n'));
      return file;
    } catch { return null; }
  }

  async resolve(query) {
    const cfg = this.state.config.tracks;
    const raw = String(query || '').trim();
    if (!raw) throw new Error('Пустой запрос');

    const url = Resolver.extractUrl(raw);
    let kind = this.classify(url);

    if (!url) {
      // текстовый поиск: сначала локальная папка, потом YouTube-поиск
      const local = this.searchLocal(raw);
      if (local && cfg.allowFiles) {
        const isVideoFile = ['\.mp4', '\.mkv', '\.webm', '\.mov', '\.m4v']
          .some((e) => local.toLowerCase().endsWith(e));
        return {
          ok: true, kind: 'file', url: local, playUrl: this.localPlayUrl(local),
          streamUrl: this.localPlayUrl(local),
          title: path.basename(local), duration: null, source: 'local', isLocal: true,
          hasVideo: isVideoFile, progressiveFound: isVideoFile,
        };
      }
      if (!cfg.allowYoutube) throw new Error('Нужна ссылка: текстовый поиск выключен');
      return this.resolveYouTubeSearch(raw);
    }

    // ВК Музыка — отдельный путь: у ВК название трека можно спросить,
    // если есть вход. Без входа в ссылке только номер записи — и раньше
    // этот номер уходил в поиск как название («audio1091469124»).
    if (kind === 'vk') return this.viaVk(url);

    // Spotify / Яндекс.Музыка: прямого потока у них нет,
    // поэтому достаём «исполнитель — название» и ищем этот трек на YouTube.
    if (kind === 'spotify' || kind === 'yandex') {
      return this.viaMusicService(url, kind);
    }

    if (kind === 'youtube' && !cfg.allowYoutube) throw new Error('Ссылки YouTube выключены в настройках');

    /**
     * ВИДЕОКЛИПЫ YouTube (то, что нужно для клипов): по умолчанию играем через
     * встройку YouTube — так же, как это делает Trula. Плюсы: любое качество
     * (до 4K), не нужен yt-dlp, не нужен вход в Google, не мешает «я не робот».
     * Поток через сервер оставляем как режим на случай, если встройка не грузится.
     */
    if (kind === 'youtube' && (cfg.videoMode ?? 'embed') !== 'stream') {
      return this.viaEmbed(url, 'youtube', 'встройка YouTube — как в Trula');
    }
    if (kind === 'soundcloud' && !cfg.allowSoundcloud) throw new Error('Ссылки SoundCloud выключены');
    if (kind === 'spotify' && cfg.allowSpotify === false) throw new Error('Spotify выключен в настройках');
    if (kind === 'yandex' && cfg.allowYandex === false) throw new Error('Яндекс.Музыка выключена в настройках');
    if (kind === 'vk' && cfg.allowVk === false) throw new Error('ВК Музыка выключена в настройках');
    if (kind === 'file' && !cfg.allowFiles) throw new Error('Файлы выключены');
    if (kind === 'other' && !cfg.allowOther) throw new Error('Прочие источники выключены');

    if (kind === 'file' && !/^https?:/i.test(url)) {
      if (!fs.existsSync(url)) throw new Error('Файл не найден');
      return {
        ok: true, kind: 'file', url, playUrl: this.localPlayUrl(url),
        title: path.basename(url), duration: null, source: 'local', isLocal: true,
      };
    }

    await this.detectYtdlp();

    if (this.ytdlp) {
      try { return await this.viaYtdlp(url, kind); } catch (err) {
        this.logger.warn(`[tracks] yt-dlp не справился: ${err.message}`);
        if (kind === 'file') return { ok: true, kind: 'file', url, title: path.basename(decodeURIComponent(url)), duration: null, source: 'direct' };
        return this.viaEmbed(url, kind, err.message);
      }
    }
    if (kind === 'file') {
      return { ok: true, kind: 'file', url, title: path.basename(decodeURIComponent(url)), duration: null, source: 'direct' };
    }
    return this.viaEmbed(url, kind);
  }

  /**
   * ВК Музыка.
   *
   * Главная проблема, которую это решает: в ссылке ВК НЕТ названия —
   * только номер записи (audio1091469124_456239017). Программа раньше
   * брала этот номер как «название» и искала его на YouTube, отсюда
   * в очереди вместо песни появлялось «audio1091469124».
   *
   * Теперь порядок такой:
   *  1) если выполнен вход во «ВКонтакте» — спрашиваем у ВК artist/title;
   *  2) если ВК отдал живой mp3 — играем прямо оттуда (без YouTube,
   *     без поиска «на слух» и без yt-dlp);
   *  3) если mp3 не отдался — ищем по настоящему названию на YouTube;
   *  4) если входа нет — честно говорим, что нужен вход, а не ищем «audio…».
   */
  async viaVk(url) {
    const cfg = this.state.config.tracks;
    if (cfg.allowVk === false) throw new Error('ВК Музыка выключена в настройках');

    const info = await this.vk.lookup(url);
    if (!info.ok) {
      const err = new Error(info.error);
      err.needsVkLogin = Boolean(info.needsLogin);
      throw err;
    }

    const name = VkClient.searchQuery(info);
    const base = {
      title: info.title || name || url,
      artist: info.artist || null,
      duration: info.duration || null,
      source: 'vk',
      kind: 'vk',
      hasVideo: false,
      progressiveFound: false,
    };

    // 1) ВК отдал прямой файл — он лучше любого поиска на YouTube
    if (info.streamUrl) {
      return {
        ...base,
        ok: true,
        url,
        streamUrl: info.streamUrl,
        audioUrl: info.streamUrl,
        // ВК проверяет Referer на файлах — прокси в server.js добавит его
        streamHeaders: { Referer: 'https://vk.com/' },
        note: info.note,
      };
    }

    // 2) файл не отдался — ищем найденное название на YouTube
    try {
      const found = await this.resolveYouTubeSearch(name);
      return {
        ...found,
        title: base.title,
        artist: base.artist,
        duration: base.duration || found.duration,
        source: 'vk',
        note: `название из ВК, играет с YouTube: «${name}»`,
      };
    } catch (err) {
      throw new Error(
        `ВК знает трек «${name}», но ни прямой файл, ни YouTube не отдали звук: ${err.message}. `
        + 'Попробуйте ссылку на YouTube или впишите «исполнитель — название».',
      );
    }
  }

  /**
   * Spotify / Яндекс.Музыка.
   * Прямого аудио-потока эти сервисы не отдают (закрытый DRM), поэтому:
   *  1) читаем страницу трека и забираем title/og:title
   *  2) ищем это название на YouTube через yt-dlp
   *  3) играем найденное (видео или звук — по режиму плеера)
   */
  async viaMusicService(url, kind) {
    let meta = { title: null, artist: null };

    // Spotify отдаёт точные данные через oEmbed — без токена и без VPN
    if (kind === 'spotify') {
      try {
        const r = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`);
        if (r.ok) {
          const j = await r.json();
          // title выглядит как «Трек - song by Исполнитель»
          const t = String(j.title || '');
          const m = t.match(/^(.*?)\s*[-–]\s*song (?:and lyrics )?by\s*(.+)$/i);
          if (m) { meta.title = m[1].trim(); meta.artist = m[2].trim(); }
          else if (t) meta.title = t;
          if (!meta.artist && j.author_name) meta.artist = j.author_name;
        }
      } catch { /* ниже есть запасной путь */ }
    }

    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36' },
        redirect: 'follow',
      });
      const html = await res.text();

      // og:title — самый надёжный источник названия
      const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
        || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
      meta.title = og ? og[1] : null;

      const ogDesc = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
      if (ogDesc) meta.artist = ogDesc[1].split(/[·•|]/)[0].trim();

      // у Spotify в title обычно «Трек - song by Исполнитель»
      if (meta.title) {
        const m = meta.title.match(/^(.*?)\s*[-–]\s*song (?:and lyrics )?by\s*(.+)$/i);
        if (m) { meta.title = m[1].trim(); meta.artist = m[2].trim(); }
      }
    } catch { /* страница могла не открыться — идём по имени из ссылки */ }

    if (!meta.title) {
      // Запасной вариант: имя из адреса.
      // ВАЖНО: у ВК в ссылке лежит только номер записи и он НЕ название —
      // такие ссылки обрабатывает viaVk(), сюда они больше не доходят.
      const tail = decodeURIComponent(url.split('/').filter(Boolean).pop() || '').replace(/\?.*$/, '');
      const isVkId = /^audio\d+_\d+$/i.test(tail) || /^\d+_\d+$/.test(tail);
      if (!isVkId) {
        meta.title = tail.replace(/[-_+]/g, ' ').trim() || null;
      }
    }
    // Если названия нет и взять его неоткуда — не выдумываем запрос,
    // а просим вставить нормальную ссылку или написать название.
    if (!meta.title || /^audio\d+_\d+$/i.test(String(meta.title))) {
      throw new Error(
        `${Resolver.serviceName(kind)}: в этой ссылке только номер трека, названия в ней нет. `
        + 'Откройте трек в ВК и скопируйте ссылку из адресной строки (или нажмите «Поделиться → Скопировать ссылку»). '
        + 'Ещё проще — напишите «исполнитель — название».',
      );
    }
    if (!meta.title) throw new Error('Не удалось узнать название трека по ссылке');

    await this.detectYtdlp();
    if (!this.ytdlp) {
      throw new Error(
        `Это ${Resolver.serviceName(kind)}. Программа не умеет играть оттуда напрямую, `
        + 'поэтому ищет этот трек на YouTube — а для поиска нужен yt-dlp. '
        + 'Нажмите «Скачать yt-dlp» на вкладке «Треки» или вставьте ссылку на YouTube.',
      );
    }

    // Яндекс.Музыку yt-dlp умеет читать напрямую (yandexmusic:track).
    // Для этого нужен вход в аккаунт — значит нужны cookies Яндекса.
    if (kind === 'yandex') {
      try {
        const direct = await this.viaYtdlp(url, 'yandex');
        return { ...direct, source: 'yandex', note: 'играет напрямую из Яндекс.Музыки' };
      } catch (err) {
        const why = /NoneType|subscriptable/i.test(String(err.message))
          ? 'нужен вход в аккаунт Яндекс.Музыки'
          : err.message;
        this.logger.warn(`[tracks] Яндекс.Музыка напрямую не вышла (${why}) — ищу на YouTube`);
      }
    }

    const query = [meta.artist, meta.title].filter(Boolean).join(' ');
    try {
      const found = await this.resolveYouTubeSearch(query);
      return {
        ...found,
        title: meta.title || found.title,
        artist: meta.artist || found.artist,
        source: kind,
        note: `найдено на YouTube по запросу «${query}»`,
      };
    } catch (err) {
      throw new Error(`Не нашли «${query}» на YouTube: ${err.message}`);
    }
  }

  static serviceName(kind) {
    return { spotify: 'Spotify', yandex: 'Яндекс.Музыка', vk: 'ВК Музыка' }[kind] || kind;
  }

  async resolveYouTubeSearch(query) {
    await this.detectYtdlp();
    if (!this.ytdlp) throw new Error('Для поиска по названию нужен yt-dlp');
    const out = await this.runYtdlp(['--no-playlist', '--print', '%(webpage_url)s', `ytsearch1:${query}`]);
    const target = out.trim().split('\n')[0];
    if (!target) throw new Error('Ничего не найдено');
    if ((this.state.config.tracks.videoMode ?? 'embed') !== 'stream') {
      return this.viaEmbed(target, 'youtube', `найдено: ${target}`);
    }
    return this.viaYtdlp(target, 'youtube');
  }

  async runYtdlp(args, timeout) {
    if (!this.ytdlp) throw new Error('yt-dlp не установлен');
    const parts = this.ytdlp.split(' ');

    // 1) cookies из окна входа в YouTube — обходят «подтвердите, что вы не робот»
    let full = [...parts.slice(1), ...args];
    // свои cookies для Яндекса, свои — для YouTube
    const isYandexUrl = args.some((a) => /yandex/i.test(String(a)));
    const cookies = this.cookiesFile(isYandexUrl ? 'yandex' : 'youtube');
    if (cookies) full = [...full, '--cookies', cookies];

    // 2) обход блокировок YouTube: пробуем несколько клиентов по очереди.
    //    tv/web_safari отдают больше форматов, чем стандартный web.
    // android_vr стоит первым не случайно: он отдаёт файл itag=18 —
    // 360p, ВИДЕО и ЗВУК в одном mp4. Именно такой файл браузер OBS играет
    // без ffmpeg. Остальные клиенты часто дают только раздельные дорожки.
    const clients = ['android_vr', 'tv', 'web_safari', 'ios', 'android', 'web'];
    const isYoutube = args.some((a) => /youtu\.?be|youtube\.com/i.test(String(a)));
    if (!isYoutube) return run(parts[0], full, timeout);

    let lastErr = null;
    for (const client of clients) {
      const withClient = [...full, '--extractor-args', `youtube:player_client=${client}`];
      try {
        const out = await run(parts[0], withClient, timeout);
        if (out && out.trim()) return out;
      } catch (err) {
        lastErr = err;
        const msg = String(err.message || '');
        // «не робот» и «форматы недоступны» — пробуем следующего клиента
        if (!/not a bot|Sign in|403|429|no formats|Unable to extract/i.test(msg)) throw err;
      }
    }
    throw lastErr || new Error('YouTube не отдал данные');
  }

  async viaYtdlp(url, kind) {
    const info = JSON.parse(await this.runYtdlp(['--no-playlist', '-J', '--no-warnings', url]));
    if (info._type === 'playlist' && info.entries?.length) {
      const first = info.entries.find(Boolean);
      if (!first) throw new Error('Пустой плейлист');
      return this.viaYtdlp(first.webpage_url || url, kind);
    }
    const duration = Number(info.duration) || null;
    const maxDur = this.state.config.tracks.maxDurationSec;
    if (maxDur && duration && duration > maxDur) {
      throw new Error(`Трек длиннее лимита (${Math.round(duration / 60)} мин > ${Math.round(maxDur / 60)} мин)`);
    }
    /**
     * ВАЖНО: раньше здесь брался ПОТОК ТОЛЬКО СО ЗВУКОМ (фильтр по acodec).
     * Из-за этого в OBS и браузере появлялся плеер, но картинки не было —
     * <video> играл m4a/webm без видеодорожки.
     *
     * Теперь сначала ищем «прогрессивный» формат: видео + звук в одном файле.
     * Если такого нет (YouTube часто отдаёт их раздельно) — берём видео
     * и отдельно звук нельзя склеить без ffmpeg, поэтому падаем в embed-плеер,
     * чтобы картинка всё равно была.
     */
    const formats = (info.formats || []).filter((f) => f && f.url);
    const hasVideo = (f) => f.vcodec && f.vcodec !== 'none';
    const hasAudio = (f) => f.acodec && f.acodec !== 'none';
    const maxH = Number(process.env.STREAMHUB_MAX_H || this.state.config.tracks?.maxVideoHeight || 720);

    const progressive = formats
      .filter((f) => hasVideo(f) && hasAudio(f) && (f.height || 0) <= maxH)
      .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.tbr || 0) - (a.tbr || 0))[0];

    const audioOnly = formats
      .filter((f) => hasAudio(f) && !hasVideo(f))
      .sort((a, b) => (b.abr || 0) - (a.abr || 0))[0];

    // прогрессивный формат = и картинка, и звук
    const streamUrl = progressive?.url || info.url || null;
    // отдельная аудиодорожка — только как запасной вариант «только звук»
    const audioUrl = audioOnly?.url || null;

    /**
     * Почему может не быть картинки:
     *  — у видео нет прогрессивного формата (только 1080p+ со звуком отдельно),
     *    а склеить их без ffmpeg нельзя;
     *  — формат найден, но браузер не умеет такой кодек (например AV1 или VP9 в старом OBS).
     * Поэтому отдаём наружу поток для видео и отдельный аудиопоток — плеер сам решит,
     * а в подсказке напишет, что именно случилось.
     */
    const videoOnly = formats
      .filter((f) => hasVideo(f) && !hasAudio(f) && (f.height || 0) <= maxH)
      .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.tbr || 0) - (a.tbr || 0))[0];


    return {
      ok: true,
      kind,
      url: info.webpage_url || url,
      title: info.title || info.fulltitle || url,
      artist: info.uploader || info.channel || null,
      duration,
      thumb: info.thumbnail || null,
      streamUrl,
      audioUrl,
      videoUrl: videoOnly?.url || null,
      videoCodec: progressive?.vcodec || videoOnly?.vcodec || null,
      videoHeight: progressive?.height || videoOnly?.height || null,
      progressiveFound: Boolean(progressive),
      hasVideo: Boolean(progressive) || Boolean(videoOnly),
      embedUrl: kind === 'youtube' ? this.youtubeEmbed(info.webpage_url || url) : null,
      source: kind,
      viaYtdlp: true,
    };
  }

  youtubeEmbed(url) {
    const id = Resolver.youtubeId(url);
    if (!id) return null;
    // www.youtube.com (не nocookie): реже упирается в ограничения автозапуска,
    // enablejsapi — чтобы плеер сообщал нам о конце трека
    // controlspanel=0 — прячем кнопки и логотип YouTube, чтобы в эфире была
    // чистая картинка (убирается и «More videos», и название канала).
    return `https://www.youtube.com/embed/${id}`
      + '?autoplay=1&rel=0&modestbranding=1&playsinline=1&enablejsapi=1'
      + '&controls=0&disablekb=1&iv_load_policy=3&fs=0';
  }

  async viaEmbed(url, kind, note) {
    let title = url;
    let thumb = null;
    let duration = null;
    if (kind === 'youtube') {
      const id = Resolver.youtubeId(url);
      try {
        const res = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${id}&format=json`);
        if (res.ok) {
          const json = await res.json();
          title = json.title || title;
          thumb = json.thumbnail_url || null;
        }
      } catch { /* ignore */ }
      // длительность нужна, чтобы очередь шла дальше, если плеер не пришлёт событие
      if (!duration) {
        try {
          await this.detectYtdlp();
          if (this.ytdlp) {
            const out = await this.runYtdlp(['--no-playlist', '--print', '%(duration)s', url], 20000);
            duration = Number(String(out).trim()) || null;
          }
        } catch { /* без длительности тоже работает */ }
      }
      return {
        ok: true, kind, url, title, duration, thumb,
        embedUrl: this.youtubeEmbed(url), source: 'youtube', note,
        hasVideo: true, progressiveFound: true,  // встройка всегда с картинкой
      };
    }
    if (kind === 'soundcloud') {
      try {
        const res = await fetch(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(url)}`);
        if (res.ok) {
          const json = await res.json();
          title = json.title || title;
          thumb = json.thumbnail_url || null;
        }
      } catch { /* ignore */ }
      return {
        ok: true, kind, url, title, duration, thumb,
        embedUrl: `https://w.soundcloud.com/player/?url=${encodeURIComponent(url)}&auto_play=true&hide_related=true`,
        source: 'soundcloud', note,
      };
    }
    return { ok: true, kind, url, title, duration, thumb, source: kind, note: note || 'прямая ссылка' };
  }
}

module.exports = { Resolver, AUDIO_EXT };
