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
    if (Resolver.youtubeId(url)) return 'youtube';
    if (/soundcloud\.com/i.test(url)) return 'soundcloud';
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
      .filter((f) => AUDIO_EXT.includes(path.extname(String(f)).toLowerCase()))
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
        return {
          ok: true, kind: 'file', url: local, playUrl: this.localPlayUrl(local),
          title: path.basename(local), duration: null, source: 'local', isLocal: true,
        };
      }
      if (!cfg.allowYoutube) throw new Error('Нужна ссылка: текстовый поиск выключен');
      return this.resolveYouTubeSearch(raw);
    }

    if (kind === 'youtube' && !cfg.allowYoutube) throw new Error('Ссылки YouTube выключены в настройках');
    if (kind === 'soundcloud' && !cfg.allowSoundcloud) throw new Error('Ссылки SoundCloud выключены');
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

  async resolveYouTubeSearch(query) {
    await this.detectYtdlp();
    if (!this.ytdlp) throw new Error('Для поиска по названию нужен yt-dlp');
    const out = await this.runYtdlp(['--no-playlist', '--print', '%(webpage_url)s', `ytsearch1:${query}`]);
    const target = out.trim().split('\n')[0];
    if (!target) throw new Error('Ничего не найдено');
    return this.viaYtdlp(target, 'youtube');
  }

  async runYtdlp(args, timeout) {
    if (!this.ytdlp) throw new Error('yt-dlp не установлен');
    const parts = this.ytdlp.split(' ');
    return run(parts[0], [...parts.slice(1), ...args], timeout);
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
    const streamUrl = info.url || (info.formats || [])
      .filter((f) => f.acodec && f.acodec !== 'none' && f.url)
      .sort((a, b) => (b.abr || 0) - (a.abr || 0))[0]?.url || null;

    return {
      ok: true,
      kind,
      url: info.webpage_url || url,
      title: info.title || info.fulltitle || url,
      artist: info.uploader || info.channel || null,
      duration,
      thumb: info.thumbnail || null,
      streamUrl,
      embedUrl: kind === 'youtube' ? this.youtubeEmbed(info.webpage_url || url) : null,
      source: kind,
      viaYtdlp: true,
    };
  }

  youtubeEmbed(url) {
    const id = Resolver.youtubeId(url);
    return id ? `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0` : null;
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
      return {
        ok: true, kind, url, title, duration, thumb,
        embedUrl: this.youtubeEmbed(url), source: 'youtube', note,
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
