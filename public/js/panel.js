/* Панель управления Stream Hub */
(() => {
  const S = {
    config: null,
    urls: {},
    chat: [],
    filters: new Set(['twitch', 'youtube', 'kick', 'vkplay', 'manual']),
    autoscroll: true,
    player: { current: null, queue: [], elapsed: 0, paused: false },
    donations: { total: 0, today: 0, count: 0, bySource: {} },
    donationsList: [],
    clips: [],
    adapters: {},
    pointsTop: [],
    tickTimer: null,
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = SH.esc;

  // Встроенные SVG-иконки: не зависят от шрифтов и Emoji-наборов в системе
  const ICONS = {
    chat: '<path d="M21 12a8 8 0 0 1-8 8H7l-4 3v-6.5A8 8 0 1 1 21 12Z"/>',
    wallet: '<path d="M3 7h14a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7Z"/><path d="M3 7a3 3 0 0 1 3-3h11"/><circle cx="17" cy="13" r="1.4"/>',
    music: '<circle cx="7" cy="18" r="3"/><circle cx="18" cy="15" r="3"/><path d="M10 18V6l11-2v11"/>',
    film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
    star: '<path d="m12 3 2.7 5.7 6.3.9-4.6 4.4 1.1 6.2L12 17.3 6.5 20.2l1.1-6.2L3 9.6l6.3-.9L12 3Z"/>',
    gear: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2 2 2 0 1 1-4 0 1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15a2 2 0 1 1 0-4 1.7 1.7 0 0 0 1.4-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 4.6a2 2 0 1 1 4 0 1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 11a2 2 0 1 1 0 4Z"/>',
    clipboard: '<rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/>',
    play: '<path d="M8 5v14l11-7Z"/>',
    pause: '<rect x="7" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
    next: '<path d="M6 5l9 7-9 7Z"/><rect x="17" y="5" width="2.5" height="14" rx="1"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1"/>',
  };
  function paintIcons(root = document) {
    root.querySelectorAll('i.ico[data-ico]').forEach((el) => {
      const name = el.dataset.ico;
      if (el.dataset.painted || !ICONS[name]) return;
      el.dataset.painted = '1';
      el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
    });
  }
  const PLATFORM_LABEL = {
    twitch: 'Twitch', youtube: 'YouTube', kick: 'Kick', vkplay: 'VK Play',
    manual: 'панель', demo: 'демо', test: 'тестовый', donatex: 'DonateX', donationalerts: 'DonationAlerts',
    donatepay: 'DonatePay', webhook: 'вебхук',
  };

  // ── навигация ────────────────────────────────────────────────────────────
  function initNav() {
    $$('#nav .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('#nav .nav-item').forEach((b) => b.classList.toggle('active', b === btn));
        $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${btn.dataset.view}`));
        if (btn.dataset.view === 'settings') renderSettings();
        if (btn.dataset.view === 'stats') renderStats();
        if (btn.dataset.view === 'goal') loadGoal();
      });
    });
  }

  // ── загрузка состояния ───────────────────────────────────────────────────
  async function loadState() {
    const st = await SH.api('/api/state');
    S.config = st.config;
    S.urls = st.urls;
    S.player = st.player;
    S.adapters = st.adapters;
    S.pointsTop = st.pointsTop;
    S.donations = st.donations || S.donations;
    S.clips = st.clips?.items || [];
    S.chat = st.chat || [];
    renderAll();
    startTick();
    detectYtdlp();
  }

  function renderAll() {
    renderAdapters();
    renderChat(true);
    renderPlayer();
    renderQueue();
    renderDonations();
    loadStats().then(renderRail);
    renderClips();
    renderPoints();
    renderUrls();
    renderFilters();
  }

  /** Безопасно записать текст: если элемента нет — молча пропустить. */
  function txt(sel, text) {
    const el = $(sel);
    if (el) el.textContent = text;
    return el;
  }

  function renderUrls() {
    txt('#urlDonate', S.urls.overlayDonate || '—');
    txt('#urlClips', S.urls.overlayClips || '—');
    txt('#brandSub', location.host);
    const cmd = S.config?.points;
    if (cmd) {
      txt('#cmdList', [cmd.commandTrack, cmd.commandClip, cmd.commandPoints, cmd.commandQueue, cmd.commandSkip, cmd.commandTop].join(' · '));
    }
  }

  // ── адаптеры ─────────────────────────────────────────────────────────────
  function renderAdapters() {
    const host = $('#adapters');
    const rows = [
      { key: 'twitch', label: 'Twitch', note: S.adapters.twitch?.hasToken ? 'токен есть' : 'аноним' },
      { key: 'youtube', label: 'YouTube' },
      { key: 'kick', label: 'Kick' },
      { key: 'vkplay', label: 'VK Play' },
      { key: 'donatex', label: 'DonateX' },
    ];
    host.innerHTML = rows.map((r) => {
      const state = S.adapters[r.key] || {};
      const cls = state.connected ? 'connected' : '';
      return `<div class="adapter ${cls}" data-adapter="${r.key}">
        <i></i><b>${r.label}</b><small>${esc(state.connected ? 'онлайн' : (state.message || r.note || 'offline'))}</small>
      </div>`;
    }).join('');
  }

  function setAdapter(key, connected, message) {
    S.adapters[key] = { ...(S.adapters[key] || {}), connected, message };
    const el = $(`.adapter[data-adapter="${key}"]`);
    if (!el) return renderAdapters();
    el.classList.toggle('connected', Boolean(connected));
    el.classList.toggle('error', /error/i.test(message || ''));
    const small = $('small', el);
    if (small) small.textContent = message || (connected ? 'онлайн' : 'offline');
  }

  // ── чат ──────────────────────────────────────────────────────────────────
  function renderFilters() {
    const host = $('#platformFilters');
    const platforms = ['twitch', 'youtube', 'kick', 'vkplay', 'manual'];
    host.innerHTML = platforms.map((p) =>
      `<button class="chip ${S.filters.has(p) ? 'on' : ''}" data-filter="${p}">${PLATFORM_LABEL[p]}</button>`).join('');
    $$('.chip', host).forEach((chip) => {
      chip.addEventListener('click', () => {
        const p = chip.dataset.filter;
        if (S.filters.has(p)) S.filters.delete(p); else S.filters.add(p);
        chip.classList.toggle('on');
        renderChat(true);
      });
    });
  }

  function messageEl(msg) {
    const el = document.createElement('div');
    const platform = msg.platform || 'manual';
    el.className = `msg ${msg.isMod ? 'is-mod' : ''} ${S.filters.has(platform) ? '' : 'hidden'}`;
    el.dataset.platform = platform;
    const badges = (msg.badges || [])
      .filter((b) => ['broadcaster', 'moderator', 'subscriber', 'vip'].includes(b))
      .map((b) => `<span class="bdg ${b}">${b === 'broadcaster' ? 'owner' : b.slice(0, 3)}</span>`)
      .join('');
    el.innerHTML = `
      <span class="p p-${platform}">${esc((PLATFORM_LABEL[platform] || platform).slice(0, 2).toUpperCase())}</span>
      <span class="who" style="color:${msg.userColor || '#c9b3ff'}">${esc(msg.user)}</span>
      ${badges}
      <span class="txt">${SH.linkify(msg.text)}</span>`;
    return el;
  }

  function renderChat(full = false) {
    const feed = $('#chatFeed');
    if (full) {
      feed.innerHTML = '';
      if (!S.chat.length) {
        feed.innerHTML = `<div class="empty" style="margin:auto">Здесь появятся сообщения со всех платформ.<br>
          Подключите каналы в настройках или нажмите «Тестовый донат», чтобы увидеть работу команд.</div>`;
      }
      S.chat.slice(-200).forEach((p) => {
        const msg = p.payload || p;
        feed.appendChild(messageEl(msg));
      });
    }
    if (S.autoscroll) feed.scrollTop = feed.scrollHeight;
    $('#navChatDot').style.display = S.filters.size ? '' : 'none';
  }

  function pushChat(msg) {
    S.chat.push({ type: 'chat', payload: msg });
    if (S.chat.length > 400) S.chat = S.chat.slice(-300);
    const feed = $('#chatFeed');
    if (feed.querySelector('.empty')) feed.innerHTML = '';
    feed.appendChild(messageEl(msg));
    while (feed.children.length > 200) feed.firstChild.remove();
    if (S.autoscroll) feed.scrollTop = feed.scrollHeight;
  }

  function initChat() {
    $('#chatAutoscroll').addEventListener('change', (e) => { S.autoscroll = e.target.checked; });
    $('#chatForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = $('#chatText').value.trim();
      if (!text) return;
      const platform = $('#chatPlatform').value;
      try {
        await SH.api('/api/chat', { method: 'POST', body: { text, platform, user: platform === 'twitch' ? (S.config.twitch.username || 'streamer') : 'стример' } });
        $('#chatText').value = '';
      } catch (err) { SH.toast(err.message, 'err'); }
    });
  }

  // ── плеер/треки ──────────────────────────────────────────────────────────
  const THUMB_ICON = {
    track: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="7" cy="18" r="3"/><circle cx="18" cy="15" r="3"/><path d="M10 18V6l11-2v11"/></svg>',
    clip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.5v5l4.5-2.5Z"/></svg>',
  };

  function renderPlayer() {
    const cur = S.player?.current;
    const thumb = $('#npThumb');
    if (cur) {
      $('#npTitle').textContent = cur.title || '—';
      const viaLabel = { donation: 'донат', points: 'баллы Twitch', clip: 'клип', reward: 'баллы канала Twitch', manual: 'панель' }[cur.via] || cur.via || '';
      const vidNote = cur.hasVideo || cur.asClip ? ' · 🎬 с видео' : ' · 🔊 только звук';
      $('#npArtist').textContent = `${cur.providerLabel || cur.artist || cur.source || ''} · ${viaLabel}${vidNote} · заказал ${cur.requestedBy}`;
      if (cur.thumb) { thumb.style.backgroundImage = `url("${cur.thumb}")`; thumb.innerHTML = ''; }
      else { thumb.style.backgroundImage = ''; thumb.innerHTML = cur.isClip ? THUMB_ICON.clip : THUMB_ICON.track; }
      const el = Number(S.player.elapsed) || 0;
      const pct = cur.duration ? Math.min(100, (el / cur.duration) * 100) : 0;
      $('#npBar').style.width = `${pct}%`;
      $('#npTime').textContent = cur.duration ? `${SH.fmtDuration(el)} / ${SH.fmtDuration(cur.duration)}` : SH.fmtDuration(el);
      $('#btnPause').textContent = S.player.paused ? 'Продолжить' : 'Пауза';
    } else {
      $('#npTitle').textContent = 'Ничего не играет';
      $('#npArtist').textContent = 'Добавьте трек или дождитесь заказа';
      thumb.style.backgroundImage = '';
      thumb.innerHTML = THUMB_ICON.track;
      $('#npBar').style.width = '0%';
      $('#npTime').textContent = '—';
    }
    const q = S.player?.queue || [];
    $('#navQueueCount').textContent = q.length;
  }

  function renderQueue() {
    const host = $('#queueList');
    const q = S.player?.queue || [];
    $('#queueCount').textContent = q.length ? `(${q.length})` : '';
    if (!q.length) { host.innerHTML = '<div class="empty">Очередь пуста</div>'; return; }
    host.innerHTML = q.map((t, i) => `
      <div class="qitem" data-id="${t.id}">
        <div class="n">${i + 1}</div>
        <div class="qi-meta">
          <div class="qi-title">${esc(t.title)}</div>
          <div class="qi-sub">
            <span>${esc(t.artist || t.source || '')}</span>
            <span>· ${esc(t.requestedBy)}</span>
            <span>${t.duration ? '· ' + SH.fmtDuration(t.duration) : ''}</span>
            ${t.via === 'donation' ? '<span style="color:#ffd76e">· донат</span>' : ''}
            ${t.isClip ? '<span style="color:#b98cff">· клип</span>' : ''}
          </div>
        </div>
        <div class="qi-actions">
          <button class="icon-btn" data-act="up" title="Выше">↑</button>
          <button class="icon-btn" data-act="down" title="Ниже">↓</button>
          <button class="icon-btn" data-act="del" title="Удалить">✕</button>
        </div>
      </div>`).join('');

    $$('.qitem', host).forEach((row) => {
      row.addEventListener('click', async (e) => {
        const btn = e.target.closest('.icon-btn');
        if (!btn) return;
        const id = row.dataset.id;
        const act = btn.dataset.act;
        try {
          if (act === 'del') await SH.api(`/api/tracks/${id}`, { method: 'DELETE' });
          else await SH.api(`/api/tracks/${id}/move`, { method: 'POST', body: { dir: act } });
        } catch (err) { SH.toast(err.message, 'err'); }
      });
    });
  }

  async function refreshPlayer() {
    try {
      const { player } = await SH.api('/api/player');
      S.player = player;
      renderPlayer(); renderQueue();
    } catch { /* ignore */ }
  }

  function startTick() {
    clearInterval(S.tickTimer);
    S.tickTimer = setInterval(() => {
      if (S.player?.current && !S.player.paused) {
        S.player.elapsed = (Number(S.player.elapsed) || 0) + 1;
        renderPlayer();
      } else if (S.player?.current) {
        renderPlayer();
      }
    }, 1000);
  }

  function initTracks() {
    $('#trackForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const query = $('#trackQuery').value.trim();
      if (!query) return;
      const user = $('#trackUser').value.trim() || 'стример';
      const btn = $('#trackForm .btn');
      btn.disabled = true; btn.textContent = 'Ищу…';
      try {
        const res = await SH.api('/api/tracks', { method: 'POST', body: { query, user } });
        S.player = res.player; renderPlayer(); renderQueue();
        $('#trackQuery').value = '';
        SH.toast(`«${res.track.title}» в очереди`, 'ok');
      } catch (err) { SH.toast(explainTrackError(err), 'err'); }
      finally { btn.disabled = false; btn.textContent = 'В очередь'; }
    });

    $('#btnSkip').addEventListener('click', async () => {
      await SH.api('/api/tracks/next', { method: 'POST' }).catch((e) => SH.toast(e.message, 'err'));
    });
    $('#btnPause').addEventListener('click', async () => {
      await SH.api('/api/tracks/pause', { method: 'POST', body: { value: !S.player.paused } }).catch((e) => SH.toast(e.message, 'err'));
    });
    $('#btnClearQueue').addEventListener('click', async () => {
      await SH.api('/api/tracks/clear', { method: 'POST' }).catch((e) => SH.toast(e.message, 'err'));
      refreshPlayer();
    });
  }

  async function detectYtdlp() {
    try {
      const res = await SH.api('/api/tracks/detect');
      const pill = $('#ytdlpState');
      pill.textContent = res.ytdlp ? `yt-dlp: найден` : 'yt-dlp: не найден (embed-режим)';
      pill.classList.toggle('ok', Boolean(res.ytdlp));
      pill.title = res.path || 'Установите yt-dlp для стриминга любых источников';
    } catch { /* ignore */ }
  }

  // ── донаты ───────────────────────────────────────────────────────────────
  // ── превью оверлеев ──────────────────────────────────────────────────────
  function initOverlayPreview() {
    const btn = $('#btnOpenNowPlaying');
    if (!btn) return;
    btn.addEventListener('click', () => {
      window.open(`${location.origin}/overlay/nowplaying.html`, '_blank');
    });
    // обновляем превью при смене трека — чтобы сравнение было честным
    setInterval(() => {
      const f = $('#pvNowPlaying');
      if (f && f.contentWindow) {
        try { f.contentWindow.location.reload(); } catch { /* сами обновятся по ws */ }
      }
    }, 20000);
  }

  // ── громкость музыки ─────────────────────────────────────────────────────
  function initVolume() {
    const slider = $('#volumeSlider');
    if (!slider) return;
    const label = $('#volumeValue');
    const icon = $('#volIcon');
    const mute = $('#volumeMute');
    let saveTimer = null;

    const paint = (vol, isMuted) => {
      slider.value = vol;
      slider.style.setProperty('--vol', `${vol}%`);
      if (label) label.textContent = `${vol}%`;
      // иконка звука: волны гаснут, а при нуле/муте перечёркиваем
      if (icon) {
        const silent = isMuted || vol === 0;
        icon.classList.toggle('is-silent', silent);
        const waves = icon.querySelectorAll('.vol-wave');
        waves.forEach((w, i) => {
          w.style.opacity = silent ? '0' : (vol < 45 && i === 1 ? '.25' : '1');
        });
      }
      if (mute) mute.checked = Boolean(isMuted);
    };

    const push = (vol, isMuted, quiet) => {
      paint(vol, isMuted);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(async () => {
        try {
          await SH.api('/api/player/volume', { method: 'PUT', body: { volume: vol, muted: isMuted } });
          if (!quiet) SH.toast(`Громкость: ${isMuted ? 'без звука' : vol + '%'}`, 'ok');
        } catch (err) { SH.toast(err.message, 'err'); }
      }, 240);
    };

    // начальное значение из настроек
    SH.api('/api/player/volume').then((d) => {
      if (d?.ok) paint(Number(d.volume) ?? 100, d.muted);
    }).catch(() => {});

    slider.addEventListener('input', () => {
      push(Number(slider.value), mute?.checked, true);
    });
    slider.addEventListener('change', () => {
      push(Number(slider.value), mute?.checked, false);
    });
    mute?.addEventListener('change', () => {
      push(Number(slider.value), mute.checked, false);
    });
  }

  // ── журнал и диагностика ─────────────────────────────────────────────────
  /** Проверка звука: тон в браузере + разбор, где может рваться */
  function initAudioCheck() {
    const btn = $('#btnAudioCheck');
    const tone = $('#btnTestTone');
    if (!btn) return;

    const playTone = async () => {
      try {
        const a = new Audio('/api/audio/test-tone');
        a.volume = Math.min(1, (Number($('#volumeSlider')?.value ?? 100)) / 100);
        await a.play();
        return 'тон проигран';
      } catch (err) { return `тон не проигрался: ${err.message}`; }
    };

    tone?.addEventListener('click', async () => {
      const r = await playTone();
      SH.toast(r === 'тон проигран'
        ? 'Тон слышен здесь? Значит звук в браузере есть — проверяйте OBS'
        : r, r === 'тон проигран' ? 'ok' : 'err');
    });

    btn.addEventListener('click', async () => {
      const host = $('#logBox');
      host.textContent = 'проверяю…';
      try {
        const { проверка } = await SH.api('/api/audio/check');
        const lines = [
          'ПРОВЕРКА ЗВУКА',
          `  играет сейчас : ${проверка.играет_сейчас ? `${проверка.играет_сейчас.title} (${проверка.играет_сейчас.источник})` : 'ничего'}`,
          `  громкость     : ${проверка.громкость}%`,
          `  без звука     : ${проверка.без_звука ? 'ДА — выключите галочку' : 'нет'}`,
          `  поток у трека : ${проверка.поток_есть ? 'есть' : 'НЕТ — перезакажите трек'}`,
          '',
          'ЧТО ДЕЛАТЬ',
          ...проверка.подсказки.map((h, i) => `  ${i + 1}. ${h}`),
        ];
        host.textContent = lines.join('\n');
      } catch (err) { host.textContent = `проверка не удалась: ${err.message}`; }
    });
  }

  function initDiagnostics() {
    if (!$('#btnLogDownload')) return;

    const download = (name, text) => {
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    };

    const refresh = async () => {
      try {
        const r = await SH.api('/api/logs?lines=400');
        $('#logBox').textContent = r.lines || 'журнал пока пуст';
        $('#logBox').scrollTop = $('#logBox').scrollHeight;
        if ($('#logPath')) $('#logPath').textContent = r.file;
      } catch (err) { $('#logBox').textContent = `не удалось прочитать журнал: ${err.message}`; }
    };

    $('#btnLogRefresh')?.addEventListener('click', refresh);

    $('#btnLogDownload')?.addEventListener('click', async () => {
      try {
        const r = await SH.api('/api/logs?lines=5000');
        download(`stream-hub-журнал-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.txt`, r.lines);
        SH.toast('Журнал сохранён', 'ok');
      } catch (err) { SH.toast(err.message, 'err'); }
    });

    // ── проверка перед эфиром ──────────────────────────────────────────────
    $('#btnPreflight')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const list = $('#preflightList');
      const pill = $('#preflightState');
      const sum = $('#preflightSummary');
      btn.disabled = true; btn.textContent = 'Проверяю…';
      pill.textContent = 'проверяю…'; pill.classList.remove('ok');
      list.innerHTML = '<div class="muted small">секунду…</div>';
      try {
        const r = await SH.api('/api/preflight');
        const icon = { ok: '✓', warn: '!', fail: '✕' };
        list.innerHTML = r.проверки.map((x) => `
          <div class="pf-row ${x.уровень}">
            <span class="pf-ico">${icon[x.уровень] || '·'}</span>
            <div>
              <b>${esc(x.пункт)}</b>
              ${x.подробно ? `<div class="pf-detail">${esc(x.подробно)}</div>` : ''}
              ${x.что_делать ? `<div class="pf-fix">${esc(x.что_делать)}</div>` : ''}
            </div>
          </div>`).join('');
        if (sum) sum.textContent = r.итог;
        pill.textContent = r.ok ? (r.предупреждений ? 'готово с замечаниями' : 'готово') : 'есть проблемы';
        if (r.ok) pill.classList.add('ok'); else pill.classList.remove('ok');
        SH.toast(r.итог, r.ok ? 'ok' : 'err');
      } catch (err) {
        list.innerHTML = `<div class="muted small">${esc(err.message)}</div>`;
        pill.textContent = 'ошибка проверки';
      } finally { btn.disabled = false; btn.textContent = 'Проверить готовность'; }
    });

    $('#btnDiagDownload')?.addEventListener('click', async () => {
      try {
        const r = await SH.api('/api/diagnostics');
        const d = r.diagnostics;
        const lines = [
          'Stream Hub — диагностика',
          `версия        : ${d.версия}`,
          `система       : ${d.система}`,
          `время         : ${d.время}`,
          `файлы данных  : ${d.файлы_данных}`,
          '',
          'ВОШЛИ В АККАУНТЫ',
          ...Object.entries(d.входы).map(([k, v]) => `  ${k.padEnd(16)} ${v ? 'да' : 'нет'}`),
          '',
          'НАСТРОЙКИ',
          `  музыка: YouTube ${d.настройки.платформы_музыки.youtube ? 'вкл' : 'выкл'}, `
            + `Spotify ${d.настройки.платформы_музыки.spotify ? 'вкл' : 'выкл'}, `
            + `Яндекс ${d.настройки.платформы_музыки.яндекс ? 'вкл' : 'выкл'}, `
            + `ВК ${d.настройки.платформы_музыки.вк ? 'вкл' : 'выкл'}`,
          `  награды Twitch: ${d.настройки.награды_twitch.включено ? 'вкл' : 'выкл'}, `
            + `цена ${d.настройки.награды_twitch.цена}, создана: ${d.настройки.награды_twitch.награда_создана ? 'да' : 'нет'}`,
          `  клипы Twitch  : ${d.настройки.клипы_twitch}`,
          `  макс. качество: ${d.настройки.макс_качество}px`,
          '',
          'ОЧЕРЕДЬ',
          `  играет: ${d.очередь.играет || '—'}`,
          `  в очереди: ${d.очередь.всего}`,
          '',
          `ошибок в журнале: ${d.ошибки_в_журнале}`,
        ];
        download(`stream-hub-диагностика-${new Date().toISOString().slice(0, 10)}.txt`, lines.join('\n'));
        SH.toast('Диагностика сохранена', 'ok');
      } catch (err) { SH.toast(err.message, 'err'); }
    });

    refresh();
  }

  // ── награды Twitch (заказ за баллы канала) ───────────────────────────────
  async function loadRewardStatus() {
    try {
      const st = await SH.api('/api/rewards/status');
      const pill = $('#rewardState');
      const cfg = S.config?.twitchRewards || {};
      if ($('#rwTitle')) $('#rwTitle').value = cfg.rewardTitle || st.rewardTitle || 'Заказать трек';
      if ($('#rwCost')) $('#rwCost').value = cfg.rewardCost ?? st.rewardCost ?? 1000;
      if ($('#rwPoll')) $('#rwPoll').value = cfg.pollSeconds ?? st.pollSeconds ?? 12;
      if ($('#rwEnabled')) $('#rwEnabled').checked = cfg.enabled !== false;
      if ($('#rwSkipQueue')) $('#rwSkipQueue').checked = cfg.skipQueue !== false;
      if ($('#rwAction')) $('#rwAction').value = cfg.rewardAction || st.rewardAction || 'track';

      if (!st.twitchReady) {
        pill.textContent = 'войдите в Twitch';
        pill.classList.remove('ok');
        return;
      }

      // Награды требуют OAuth-прав: cookie из обычного «Войти» их не даёт.
      // Показываем это прямо в статусе, иначе выглядит как «сломалось».
      if (st.scopesKnown && !st.rewardsReady) {
        pill.textContent = 'нужен вход с правами на награды';
        pill.classList.remove('ok');
        const out = $('#rewardOut');
        if (out && !out.textContent.trim()) {
          out.textContent = 'Чат работает, но награды создать нельзя: '
            + (st.scopes && st.scopes.length
              ? `в токене нет channel:manage:redemptions (выданы: ${st.scopes.join(', ')})`
              : 'у токена нет прав (это cookie от сайта)')
            + '. Нажмите «Войти (награды)» в блоке «Вход в аккаунты».';
        }
        return;
      }

      // спрашиваем Twitch, есть ли права на награды — без гаданий
      try {
        const chk = await SH.api('/api/rewards/check');
        if (!chk.ok) {
          pill.textContent = chk.reason === 'no_scope' ? 'нужен повторный вход в Twitch' : 'нет доступа к наградам';
          pill.classList.remove('ok');
          const out = $('#rewardOut');
          if (out) out.textContent = chk.text;
          return;
        }
      } catch { /* если проверка не удалась — не мешаем работе */ }

      if (st.rewardId) {
        pill.textContent = `награда активна: ${st.rewardTitle}`;
        pill.classList.add('ok');
      } else {
        pill.textContent = 'награда ещё не создана';
        pill.classList.remove('ok');
      }
    } catch { /* ignore */ }
  }

  function initRewards() {
    if (!$('#btnCreateReward')) return;

    const save = async () => {
      try {
        const patch = {
          twitchRewards: {
            enabled: $('#rwEnabled').checked,
            rewardTitle: $('#rwTitle').value.trim() || 'Заказать трек',
            rewardCost: Number($('#rwCost').value) || 1000,
            pollSeconds: Math.max(5, Number($('#rwPoll').value) || 12),
            // намерение пользователя: баллы списываются сразу, без очереди
            skipQueue: Boolean($('#rwSkipQueue')?.checked),
            rewardAction: $('#rwAction')?.value === 'clip' ? 'clip' : 'track',
          },
        };
        const wantSkip = Boolean($('#rwSkipQueue')?.checked);
        await SH.api('/api/config', { method: 'PUT', body: patch });
        // галочку «баллы списываются сразу» у существующей награды переключаем
        // отдельным запросом: Twitch разрешает это только своему приложению
        if (S.config?.twitchRewards?.rewardId && wantSkip !== (S.config?.twitchRewards?.skipQueue !== false)) {
          try {
            const r = await SH.api('/api/rewards/skip-queue', { method: 'POST', body: { value: wantSkip } });
            SH.toast(r.changed ? (wantSkip ? 'Баллы теперь списываются сразу' : 'Заказы снова через очередь подтверждений') : 'Настройка не изменилась', 'ok');
          } catch (err) {
            SH.toast(err.message, 'err');
            $('#rewardOut').textContent = err.message;
          }
        }
        await SH.api('/api/rewards/restart', { method: 'POST' });
        SH.toast('Настройки награды сохранены', 'ok');
        await loadState();
        loadRewardStatus();
      } catch (err) { SH.toast(err.message, 'err'); }
    };

    $('#btnSaveReward')?.addEventListener('click', save);

    $('#btnCreateReward')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true; btn.textContent = 'Создаю…';
      try {
        // сначала сохраняем цену и название, потом создаём
        await save();
        const { reward } = await SH.api('/api/rewards/create', { method: 'POST' });
        SH.toast(`Награда «${reward.title}» готова: ${reward.cost} баллов`, 'ok');
        $('#rewardOut').textContent = `id ${reward.id} · ${reward.cost} баллов · ${reward.is_enabled ? 'включена' : 'выключена'}`;
        await loadRewardStatus();
      } catch (err) {
        SH.toast(err.message, 'err');
        $('#rewardOut').textContent = err.message;
      } finally { btn.disabled = false; btn.textContent = 'Создать награду в Twitch'; }
    });

    $('#btnDiagRewards')?.addEventListener('click', async () => {
      const host = $('#rewardList');
      host.innerHTML = '<div class="empty small">проверяю…</div>';
      try {
        const d = await SH.api('/api/rewards/diagnose');
        const lines = d.steps.map((s) => `${s.успех ? '✓' : '✗'} ${s.шаг}: ${s.текст}`);
        const mismatch = d.канал_совпадает === false;
        host.innerHTML = `
          <div class="reward-item" style="flex-direction:column;align-items:flex-start;gap:6px">
            <b>Проверка награды</b>
            <span class="muted small">канал в настройках: ${esc(d.канал_в_настройках)}</span>
            <span class="muted small">канал по токену: ${esc(d.канал_по_токену)}</span>
            ${mismatch ? `<span style="color:#ffb84d;font-size:12px">
              ⚠ Названия не совпадают — исправьте поле «Канал» в настройках на «${esc(d.канал_по_токену)}»
            </span>` : ''}
            <span class="muted small">свои баллы программы: ${d.свои_баллы ? 'ВКЛЮЧЕНЫ (не нужно)' : 'выключены, правильно'}</span>
            <div style="font-size:12px;line-height:1.7">${lines.map((l) => esc(l)).join('<br>')}</div>
          </div>`;
        const bad = d.steps.find((s) => !s.успех);
        if (!bad) SH.toast('Всё в порядке — награда должна создаваться', 'ok');
        else SH.toast(`Заминка на шаге: ${bad.шаг}`, 'err');
      } catch (err) { host.innerHTML = `<div class="empty small">${esc(err.message)}</div>`; }
    });

    $('#btnListRewards')?.addEventListener('click', async () => {
      const host = $('#rewardList');
      host.innerHTML = '<div class="empty small">запрашиваю…</div>';
      try {
        const { rewards } = await SH.api('/api/rewards');
        const current = S.config?.twitchRewards?.rewardId || '';
        host.innerHTML = rewards.length
          ? rewards.map((r) => `
            <div class="reward-item">
              <span class="ri-cost">${r.cost}</span>
              <span class="ri-name">${esc(r.title)}${r.id === current ? ' <span class="ri-state">· используется</span>' : ''}</span>
              <span class="ri-state">${r.is_enabled ? 'включена' : 'выключена'} · ${r.is_user_input_required ? 'нужен текст' : 'без текста'}${r.skipQueue ? ' · выполн. сразу' : ' · очередь'}</span>
              <button class="btn ghost tiny" data-pick="${r.id}" ${r.id === current ? 'disabled' : ''}>Использовать</button>
            </div>`).join('')
          : '<div class="empty small">наград нет — создайте в кабинете Twitch или нажмите «Создать награду в Twitch»</div>';

        // выбрать награду, созданную вручную в кабинете Twitch
        host.querySelectorAll('[data-pick]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              const res = await SH.api('/api/rewards/pick', { method: 'POST', body: { id: btn.dataset.pick } });
              SH.toast(`Награда «${res.reward.title}» подключена`, 'ok');
              if (!res.требует_текст) {
                SH.toast('ВАЖНО: в кабинете Twitch включите «Требовать текст от зрителя» — иначе ссылку некуда вписать', 'err');
              }
              // без прав записи награда должна выполняться сама, иначе заказы зависнут
              if (!res.reward.should_redemptions_skip_request_queue) {
                SH.toast('В кабинете Twitch включите «Skip Reward Requests Queue» — тогда заказ выполняется автоматически и права на управление наградой не нужны', 'err');
              }
              await loadState();
              $('#btnListRewards')?.click();
            } catch (err) { SH.toast(err.message, 'err'); }
          });
        });
      } catch (err) { host.innerHTML = `<div class="empty small">${esc(err.message)}</div>`; }
    });

    loadRewardStatus();
  }

  // ── полоска донатов ──────────────────────────────────────────────────────
  /** rgba(...) или #rrggbb → #rrggbb (для input[type=color]) */
  function rgbaToHex(v) {
    const str = String(v || '').trim();
    if (str.startsWith('#')) return str.length === 4
      ? `#${str[1]}${str[1]}${str[2]}${str[2]}${str[3]}${str[3]}` : str;
    const m = str.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
    if (!m) return '#2b2f3d';
    const h = (n) => Number(n).toString(16).padStart(2, '0');
    return `#${h(m[1])}${h(m[2])}${h(m[3])}`;
  }

  /** #rrggbb → rgba(r,g,b,alpha) */
  function hexToRgba(hex, alpha = 0.75) {
    const h = String(hex || '').replace('#', '');
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    if (full.length !== 6) return `rgba(43,47,61,${alpha})`;
    const r = parseInt(full.slice(0, 2), 16);
    const g = parseInt(full.slice(2, 4), 16);
    const b = parseInt(full.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  const GOAL_PRESETS = {
    purple: { accent: '#a970ff', accent2: '#ff4fa3', textColor: '#ffffff' },
    fire:   { accent: '#ff7a18', accent2: '#ff2d55', textColor: '#ffffff' },
    mint:   { accent: '#4ade80', accent2: '#22d3ee', textColor: '#04231a' },
    gold:   { accent: '#ffd35c', accent2: '#ff9f1a', textColor: '#2a1a00' },
    ice:    { accent: '#7dd3fc', accent2: '#6366f1', textColor: '#ffffff' },
    mono:   { accent: '#e5e7eb', accent2: '#9ca3af', textColor: '#111827' },
  };

  let goalState = null;
  let goalTimer = null;

  const GOAL_FIELDS = {
    gTitle:      { key: 'title', type: 'str' },
    gMode:       { key: 'mode', type: 'str' },
    gTarget:     { key: 'target', type: 'num' },
    gCustom:     { key: 'customCurrent', type: 'num' },
    gAccent:     { key: 'accent', type: 'str' },
    gAccent2:    { key: 'accent2', type: 'str' },
    gText:       { key: 'textColor', type: 'str' },
    gTrackBg:    { key: 'trackBg', type: 'color' },
    gTrackBorder:{ key: 'trackBorder', type: 'bool' },
    gShowGhost:  { key: 'showGhost', type: 'bool' },
    gShowKnob:   { key: 'showKnob', type: 'bool' },
    gBarHeight:  { key: 'barHeight', type: 'num' },
    gRadius:     { key: 'radius', type: 'num' },
    gFontSize:   { key: 'fontSize', type: 'num' },
    gHeight:     { key: 'height', type: 'num' },
    gShowTitle:  { key: 'showTitle', type: 'bool' },
    gShowTarget: { key: 'showTarget', type: 'bool' },
    gShowPercent:{ key: 'showPercent', type: 'bool' },
    gShowTop:    { key: 'showTop', type: 'bool' },
    gLabelMode:  { key: 'labelMode', type: 'str' },
    gAnimate:    { key: 'animate', type: 'bool' },
    gGlow:       { key: 'glow', type: 'bool' },
    gStripes:    { key: 'stripes', type: 'bool' },
    gCelebrate:  { key: 'celebrate', type: 'bool' },
    gEnabled:    { key: 'enabled', type: 'bool' },
  };

  const money0 = (n) => `${Math.round(Number(n) || 0).toLocaleString('ru-RU')} ₽`;

  /** Собрать текущие значения из полей вкладки */
  function readGoalForm() {
    const out = {};
    for (const [id, f] of Object.entries(GOAL_FIELDS)) {
      const el = $(`#${id}`);
      if (!el) continue;
      if (f.type === 'bool') out[f.key] = el.checked;
      else if (f.type === 'num') out[f.key] = Number(el.value) || 0;
      else if (f.type === 'color') out[f.key] = hexToRgba(el.value, 0.75);
      else out[f.key] = el.value;
    }
    return out;
  }

  /** Записать конфиг в поля вкладки */
  function fillGoalForm(cfg) {
    for (const [id, f] of Object.entries(GOAL_FIELDS)) {
      const el = $(`#${id}`);
      if (!el) continue;
      const v = cfg[f.key];
      if (f.type === 'bool') el.checked = Boolean(v);
      else if (f.type === 'color') el.value = rgbaToHex(v);
      else el.value = v ?? '';
    }
    $('#gCustomWrap').style.display = (cfg.mode === 'custom') ? '' : 'none';
  }

  /** Нарисовать предпросмотр по текущим полям (без запроса к серверу) */
  function paintGoalPreview(goal) {
    const cfg = goal?.config || readGoalForm();
    const target = Math.max(1, Number(cfg.target) || 1);
    // предпросмотр: для «вручную» берём поле, иначе — реальные цифры с сервера
    const current = cfg.mode === 'custom'
      ? Math.max(0, Number(cfg.customCurrent) || 0)
      : Math.max(0, Number(goal?.current) || 0);
    const pct = Math.max(0, Math.min(100, (current / target) * 100));

    // корень предпросмотра: сама вкладка (id стабилен)
    const state1 = $('#view-goal');
    if (!state1) return;

    const title = $('#gwTitle');
    title.innerHTML = cfg.showTitle === false ? '' :
      `${esc(cfg.title || 'Цель стрима')}<small>${
        { today: 'за сегодня', week: 'за неделю', month: 'за месяц', total: 'за всё время', custom: 'вручную' }[cfg.mode] || ''
      }</small>`;
    title.style.color = cfg.textColor || '#fff';

    const parts = [];
    if (cfg.labelMode !== 'percent') {
      parts.push(`<span class="gw-now">${money0(current)}</span>`);
      if (cfg.showTarget !== false) parts.push(`<span class="gw-of">из ${money0(target)}</span>`);
    }
    if (cfg.showPercent !== false && cfg.labelMode !== 'money') {
      const done = current >= target;
      parts.push(`<span class="gw-pct">${done ? '✓ цель' : `${Math.round(pct)}%`}</span>`);
    }
    const nums = $('#gwNums');
    nums.innerHTML = parts.join(' ');
    nums.style.color = cfg.textColor || '#fff';

    const track = $('#gwTrack');
    track.style.height = `${cfg.barHeight || 14}px`;
    track.style.borderRadius = `${cfg.radius ?? 999}px`;
    track.style.background = cfg.trackBg || 'rgba(255,255,255,.13)';
    track.style.boxShadow = cfg.trackBorder === false
      ? 'none'
      : `inset 0 0 0 1px ${cfg.trackBorderColor || 'rgba(255,255,255,.16)'}`;

    const fill = $('#gwFill');
    fill.style.background = `linear-gradient(90deg, ${cfg.accent}, ${cfg.accent2})`;
    fill.style.width = `${pct}%`;

    // «призрак» градиента под всей полоской — цвета видны при любом прогрессе
    const ghost = $('#gwGhost');
    if (ghost) {
      ghost.style.background = `linear-gradient(90deg, ${cfg.accent}, ${cfg.accent2})`;
      ghost.style.opacity = String(cfg.ghostOpacity ?? 0.3);
      ghost.style.display = cfg.showGhost === false ? 'none' : '';
    }
    // маркер на конце заливки
    const knob = $('#gwKnob');
    if (knob) {
      knob.style.left = `${Math.min(100, Math.max(0, pct))}%`;
      knob.style.color = cfg.accent;
      knob.style.display = cfg.showKnob === false ? 'none' : '';
    }

    const set = (sel, prop, val) => {
      const node = $(sel);
      if (!node) return;
      node.style[prop] = val;
    };
    set('#gwStripes', 'display', cfg.stripes ? 'block' : 'none');
    set('#gwGlow', 'display', cfg.glow === false ? 'none' : '');
    set('#gwGlow', 'background', `linear-gradient(90deg, ${cfg.accent}, ${cfg.accent2})`);
    set('#gwGlow', 'width', `${pct}%`);
    set('#view-goal', 'fontSize', `${cfg.fontSize || 15}px`);
  }

  /** Загрузить состояние полоски с сервера */
  async function loadGoal() {
    try {
      const { goal } = await SH.api('/api/goal');
      goalState = goal;
      fillGoalForm(goal.config);
      paintGoalPreview(goal);
      const pct = Math.round(goal.percent);
      $('#navGoalPct').textContent = `${pct}%`;
      $('#goalSourceNote').textContent = goal.config.mode === 'custom'
        ? 'собрано задано вручную'
        : `считается ${goal.modeLabel}: ${money0(goal.current)}`;
      const url = S.urls?.overlayGoal || `${location.origin}/overlay/goal.html`;
      $('#urlGoal').textContent = url;
      return goal;
    } catch { return null; }
  }

  async function saveGoal(patch) {
    try {
      const { goal } = await SH.api('/api/goal', { method: 'POST', body: patch });
      goalState = goal;
      paintGoalPreview(goal);
      $('#navGoalPct').textContent = `${Math.round(goal.percent)}%`;
      return goal;
    } catch (err) { SH.toast(err.message, 'err'); return null; }
  }

  function initGoal() {
    if (!$('#view-goal')) return;

    // живое обновление предпросмотра при любом изменении
    Object.keys(GOAL_FIELDS).forEach((id) => {
      const el = $(`#${id}`);
      if (!el) return;
      el.addEventListener('input', () => {
        const cfg = readGoalForm();
        if (el.id === 'gMode') $('#gCustomWrap').style.display = cfg.mode === 'custom' ? '' : 'none';
        paintGoalPreview({ config: cfg, current: goalState?.current, percent: 0 });
      });
      // сохранение по отпусканию (для range/color — сразу)
      el.addEventListener('change', () => {
        const cfg = readGoalForm();
        clearTimeout(goalTimer);
        goalTimer = setTimeout(() => saveGoal(cfg), 250);
      });
    });

    // пресеты
    $$('#goalPresets .preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = GOAL_PRESETS[btn.dataset.preset];
        if (!preset) return;
        $$('#goalPresets .preset').forEach((b) => b.classList.toggle('on', b === btn));
        $('#gAccent').value = preset.accent;
        $('#gAccent2').value = preset.accent2;
        $('#gText').value = preset.textColor;
        saveGoal({ ...readGoalForm(), ...preset });
      });
    });

    // быстрые кнопки
    const adjust = async (delta) => {
      try {
        const { goal } = await SH.api('/api/goal/adjust', { method: 'POST', body: { delta } });
        goalState = goal;
        fillGoalForm(goal.config);
        paintGoalPreview(goal);
        $('#navGoalPct').textContent = `${Math.round(goal.percent)}%`;
      } catch (err) { SH.toast(err.message, 'err'); }
    };
    $('#btnGoalPlus1000')?.addEventListener('click', () => adjust(1000));
    $('#btnGoalPlus500')?.addEventListener('click', () => adjust(500));
    $('#btnGoalReset')?.addEventListener('click', async () => {
      // сброс: вернуть авторежим по донатам
      await saveGoal({ mode: 'today', customCurrent: 0 });
      await loadGoal();
      SH.toast('Сброшено: снова считаем по донатам', 'ok');
    });

    $('#btnGoalSave')?.addEventListener('click', async () => {
      const goal = await saveGoal(readGoalForm());
      if (goal) SH.toast('Полоска сохранена', 'ok');
    });

    $('#btnGoalCopy')?.addEventListener('click', async () => {
      const url = $('#urlGoal').textContent;
      try { await navigator.clipboard.writeText(url); SH.toast('Ссылка скопирована', 'ok'); }
      catch { window.prompt('Скопируйте ссылку:', url); }
    });

    loadGoal();
    // раз в 20 секунд подтягиваем реальные суммы (донаты могли прийти)
    setInterval(() => {
      if ($('#view-goal')?.classList.contains('active')) loadGoal();
    }, 20000);
  }

  // ── статистика донатов ───────────────────────────────────────────────────
  const money = (n) => `${Math.round(Number(n) || 0).toLocaleString('ru-RU')} ₽`;

  async function loadStats() {
    try {
      const { stats } = await SH.api('/api/donations/stats');
      S.stats = stats;
      return stats;
    } catch { return null; }
  }

  /** Правая панель в мультичате — короткая сводка */
  function renderRail(stats) {
    if (!stats) return;
    $('#railToday').textContent = money(stats.today);
    $('#railTodayCount').textContent = `${stats.count} донатов всего`;
    $('#railWeek').textContent = money(stats.week);
    $('#railMonth').textContent = money(stats.month);
    $('#railAvg').textContent = money(stats.avg);
    $('#railMax').textContent = money(stats.max);
    $('#navStatsTotal').textContent = stats.total ? money(stats.total) : '—';

    const feed = $('#railFeed');
    if (!stats.recent.length) { feed.innerHTML = '<div class="empty small">Пока пусто</div>'; return; }
    feed.innerHTML = stats.recent.slice(0, 30).map((d) => `
      <div class="rail-item">
        <span class="ru">${esc(d.user)}</span>
        <span class="ra">${money(d.amount)}</span>
      </div>`).join('');
  }

  /** Полная вкладка «Статистика донатов» */
  async function renderStats() {
    const stats = await loadStats();
    if (!stats) return;
    renderRail(stats);

    $('#stTotal').textContent = money(stats.total);
    $('#stToday').textContent = money(stats.today);
    $('#stWeek').textContent = money(stats.week);
    $('#stMonth').textContent = money(stats.month);
    $('#stCount').textContent = stats.count;
    $('#stAvg').textContent = money(stats.avg);

    // график по дням
    const chart = $('#stChart');
    const maxDay = Math.max(1, ...stats.byDay.map((d) => d.amount));
    if (!stats.count) {
      chart.innerHTML = '<div class="empty">Данных пока нет — проведите тестовый донат</div>';
    } else {
      chart.innerHTML = stats.byDay.map((d) => {
        const h = Math.round((d.amount / maxDay) * 150);
        const label = d.date.slice(8) + '.' + d.date.slice(5, 7);
        return `<div class="chart-bar" title="${d.date}: ${money(d.amount)} (${d.count})">
          <span class="val">${d.amount ? Math.round(d.amount) : ''}</span>
          <div class="fill" style="height:${h}px"></div>
          <span class="lbl">${label}</span>
        </div>`;
      }).join('');
    }

    // источники
    const src = Object.entries(stats.bySource).sort((a, b) => b[1].amount - a[1].amount);
    const maxSrc = Math.max(1, ...src.map(([, v]) => v.amount));
    $('#stSources').innerHTML = src.length
      ? src.map(([name, v]) => `
        <div class="src-row">
          <span class="sn">${esc(PLATFORM_LABEL[name] || name)}</span>
          <span class="sb"><i style="width:${Math.round((v.amount / maxSrc) * 100)}%"></i></span>
          <span class="sv">${money(v.amount)} · ${v.count}</span>
        </div>`).join('')
      : '<div class="empty">Нет данных</div>';

    // топ донатеров
    $('#stTop').innerHTML = stats.top.length
      ? stats.top.map((u, i) => `
        <div class="top-row">
          <span class="place ${i < 3 ? `p${i + 1}` : ''}">${i + 1}</span>
          <span class="tu">${esc(u.user)} <span class="tc">${u.count}×</span></span>
          <span class="ta">${money(u.amount)}</span>
        </div>`).join('')
      : '<div class="empty">Нет данных</div>';

    // история
    $('#stHistory').innerHTML = stats.recent.length
      ? stats.recent.map((d) => `
        <div class="don">
          <div class="don-top">
            <span class="don-user">${esc(d.user)}</span>
            <span class="don-amount">${money(d.amount)}</span>
          </div>
          ${d.message ? `<div class="don-msg">${SH.linkify(d.message)}</div>` : ''}
          <div class="don-meta">
            <span class="tag">${esc(PLATFORM_LABEL[d.source] || d.source)}</span>
            <span>${new Date(d.ts).toLocaleString('ru-RU')}</span>
          </div>
        </div>`).join('')
      : '<div class="empty">Пока тихо</div>';
  }

  function renderDonations() {
    const d = S.donations || {};
    $('#statTotal').textContent = `${Math.round(d.total || 0)} ₽`;
    $('#statToday').textContent = `${Math.round(d.today || 0)} ₽`;
    const count = S.donationsList.length || Object.values(d.bySource || {}).reduce((a, b) => a + b, 0);
    $('#statCount').textContent = count;
    $('#statAvg').textContent = `${Math.round((d.total || 0) / Math.max(1, count))} ₽`;
    $('#navDonateTotal').textContent = `${Math.round(d.today || 0)} ₽`;

    const feed = $('#donateFeed');
    if (!S.donationsList.length) { feed.innerHTML = '<div class="empty">Пока тихо. Нажмите «Тестовый донат».</div>'; return; }
    feed.innerHTML = S.donationsList.slice(0, 40).map((x) => `
      <div class="don">
        <div class="don-top">
          <span class="don-user">${esc(x.user)}</span>
          <span class="don-amount">${x.amount} ${esc(x.currency)}</span>
        </div>
        ${x.message ? `<div class="don-msg">${SH.linkify(x.message)}</div>` : ''}
        ${x.voice?.url || x.voice?.video ? '<div class="don-msg" style="color:#b98cff">🎙 голосовое сообщение</div>' : ''}
        <div class="don-meta">
          <span class="tag">${esc(PLATFORM_LABEL[x.source] || x.source)}</span>
          <span>${new Date(x.ts).toLocaleTimeString()}</span>
        </div>
      </div>`).join('');
  }

  function onDonation(d) {
    S.donationsList.unshift(d);
    S.donationsList = S.donationsList.slice(0, 100);
    S.donations.count = (S.donations.count || 0) + 1;
    renderDonations();
    loadStats().then((st) => { renderRail(st); if ($('#view-stats')?.classList.contains('active')) renderStats(); });
    const prev = $('#donatePreview');
    prev.innerHTML = `<div class="dp-user">${esc(d.user)}</div>
      <div class="dp-amount">${d.amount} ${esc(d.currency)}</div>
      <div class="dp-msg">${SH.linkify(d.message || '')}</div>`;
    prev.classList.remove('flash'); void prev.offsetWidth; prev.classList.add('flash');
  }

  function initDonations() {
    $('#testDonateForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await SH.api('/api/donation/test', {
          method: 'POST',
          body: { amount: Number($('#tdAmount').value) || 100, user: $('#tdUser').value, message: $('#tdMsg').value },
        });
      } catch (err) { SH.toast(err.message, 'err'); }
    });
    $('#btnTestDonate').addEventListener('click', () => {
      $('#testDonateForm').requestSubmit();
      $$('#nav .nav-item').find((b) => b.dataset.view === 'donations')?.click();
    });
  }

  // ── клипы ────────────────────────────────────────────────────────────────
  function renderClips() {
    const host = $('#clipLog');
    $('#navClipCount').textContent = S.clips.length;
    if (!S.clips.length) { host.innerHTML = '<div class="empty">Ещё нет клипов</div>'; return; }
    host.innerHTML = S.clips.map((c) => `
      <div class="clip-item">
        ${c.thumb ? `<img src="${esc(c.thumb)}" alt="" />` : '<div style="width:64px;height:36px;border-radius:6px;background:#101220;display:grid;place-items:center">🎬</div>'}
        <div style="min-width:0;flex:1">
          <a href="${esc(c.url)}" target="_blank" rel="noreferrer">${esc(c.title || c.clipId || c.url)}</a>
          <div class="cm">${esc(c.user || '—')} · ${esc(PLATFORM_LABEL[c.platform] || c.platform)} · ${new Date(c.ts).toLocaleString()}</div>
        </div>
      </div>`).join('');
  }

  function initClips() {
    $('#clipForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = $('#clipUrl').value.trim();
      if (!url) return;
      try {
        const res = await SH.api('/api/clips/play', { method: 'POST', body: { url, user: $('#clipUser').value } });
        S.player = res.player; renderPlayer(); renderQueue();
        $('#clipUrl').value = '';
        const prev = $('#clipPreview');
        if (res.clip?.platform === 'twitch') {
          prev.innerHTML = `<iframe src="https://clips.twitch.tv/embed?clip=${encodeURIComponent(res.clip.clipId)}&parent=${location.hostname}&autoplay=false" allowfullscreen></iframe>`;
        } else {
          prev.innerHTML = `<div style="text-align:center">🎬<br><small>${esc(res.clip?.title || 'Клип в очереди')}</small></div>`;
        }
        SH.toast('Клип отправлен в эфир', 'ok');
      } catch (err) { SH.toast(err.message, 'err'); }
    });

    $('#btnCreateClip').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true; btn.textContent = 'Создаю…';
      try {
        const res = await SH.api('/api/clips/create', { method: 'POST', body: { user: 'стример' } });
        if (res.player) { S.player = res.player; renderPlayer(); renderQueue(); }
        const clipId = res.clip?.clipId;
        const prev = $('#clipPreview');
        if (clipId && prev) {
          prev.innerHTML = `<iframe src="https://clips.twitch.tv/embed?clip=${encodeURIComponent(clipId)}&parent=${location.hostname}&autoplay=false" allowfullscreen></iframe>`;
        } else if (prev) {
          prev.innerHTML = `<div style="text-align:center">🎬<br><small>${esc(res.clip?.title || 'Клип создан')}</small></div>`;
        }
        SH.toast(clipId ? `Клип ${clipId} создан и ушёл в эфир` : 'Клип создан', 'ok');
      } catch (err) { SH.toast(err.message, 'err'); }
      finally { btn.disabled = false; btn.textContent = 'Сделать клип'; }
    });
  }

  // ── баллы ────────────────────────────────────────────────────────────────
  function renderPoints() {
    const host = $('#pointsTable');
    const top = S.pointsTop || [];
    if (!top.length) { host.innerHTML = '<div class="empty">Пока никого</div>'; return; }
    host.innerHTML = top.map((t, i) => `
      <div class="trow">
        <span class="rank">${i + 1}</span>
        <span>${esc(t.user)}</span>
        <span class="muted small">${esc(PLATFORM_LABEL[t.platform] || t.platform)}</span>
        <span class="pts">${t.points}</span>
      </div>`).join('');
  }

  // ── настройки ────────────────────────────────────────────────────────────
  const SCHEMA = [
    {
      title: 'Twitch', icon: 'twitch', fields: [
        { path: 'twitch.enabled', label: 'Включить', type: 'bool' },
        { path: 'twitch.channel', label: 'Канал', hint: 'логин, без # — подставится сам после входа' },
        { path: 'twitch.username', label: 'Бот-аккаунт (логин)', hint: 'необязательно: второй аккаунт для ответов' },
        // награды за баллы живут только на OAuth-приложении: cookie из окна
        // «Войти» прав на награды не даёт никогда
        { path: 'twitch.clientId', label: 'Client ID (для наград)', hint: 'dev.twitch.tv/console/apps → Register Your Application' },
        { path: 'twitch.clientSecret', label: 'Client Secret (для наград)', type: 'password', hint: 'нужен, чтобы токен наград продлевался сам' },
      ],
    },
    {
      title: 'YouTube', icon: 'youtube', fields: [
        { path: 'youtube.enabled', label: 'Включить', type: 'bool' },
        { path: 'youtube.liveId', label: 'ID трансляции', hint: 'из ссылки watch?v=… или /live/…' },
      ],
    },
    { title: 'Kick', icon: 'kick', fields: [{ path: 'kick.enabled', label: 'Включить', type: 'bool' }, { path: 'kick.channel', label: 'Канал (slug)' }] },
    {
      title: 'VK Play Live', icon: 'vkplay', fields: [
        { path: 'vkplay.enabled', label: 'Включить', type: 'bool' },
        { path: 'vkplay.channelUrl', label: 'URL канала' },
        { path: 'vkplay.wsUrl', label: 'WS моста', hint: 'если есть свой скрейпер/бот (ws://…)' },
      ],
    },
    {
      title: 'Донаты', icon: 'money', fields: [
        { path: 'donations.donationAlerts.enabled', label: 'DonationAlerts включить', type: 'bool', hint: 'токен подставляется кнопкой «Войти» в блоке «Вход в аккаунты»' },
        { path: 'donations.donatePay.enabled', label: 'DonatePay включить', type: 'bool' },
        { path: 'donations.donateX.enabled', label: 'DonateX включить', type: 'bool' },
        { path: 'donations.donateX.token', label: 'Токен DonateX', type: 'password',
          hint: 'кабинет → Настройки → API и доступ → external token (бессрочный, без прав). Кнопка «Войти» попробует забрать его сама' },
        { path: 'donations.pollSeconds', label: 'Интервал опроса, с', type: 'number' },
        { path: 'donations.webhookSecret', label: 'Webhook secret', type: 'password', hint: 'POST /api/webhook/donation' },
      ],
    },
    {
      title: 'Баллы и цены', icon: 'star', fields: [
        { path: 'points.enabled', label: 'Свои баллы (внутренние) — не нужно', type: 'bool',
          hint: 'выключено: заказ идёт за баллы канала Twitch. Включайте только если хотите свою валюту' },
        { path: 'points.perMessage', label: 'Баллов за сообщение', type: 'number' },
        { path: 'points.cooldownSec', label: 'Кулдаун, с', type: 'number' },
        { path: 'points.currencyName', label: 'Название валюты' },
        { path: 'points.trackPrice', label: 'Цена трека', type: 'number' },
        { path: 'points.clipPrice', label: 'Цена клипа', type: 'number' },
      ],
    },
    {
      title: 'Треки', icon: 'music', fields: [
        { path: 'tracks.maxQueue', label: 'Максимум в очереди', type: 'number' },
        { path: 'tracks.maxDurationSec', label: 'Лимит длительности, с', type: 'number' },
        { path: 'tracks.autoPlay', label: 'Автовоспроизведение', type: 'bool' },
        { path: 'tracks.allowYoutube', label: 'YouTube', type: 'bool' },
        { path: 'tracks.allowSoundcloud', label: 'SoundCloud', type: 'bool' },
        { path: 'tracks.allowSpotify', label: 'Spotify (ищем на YouTube)', type: 'bool' },
        { path: 'tracks.allowYandex', label: 'Яндекс.Музыка (ищем на YouTube)', type: 'bool' },
        { path: 'tracks.allowVk', label: 'ВК Музыка', type: 'bool',
          hint: 'ссылка вида vk.com/audio-123_456: название берём из ВК (нужен вход во «ВКонтакте»), при возможности играем прямо оттуда' },
        { path: 'tracks.videoMode', label: 'Как показывать клипы YouTube', type: 'select',
          options: [
            { value: 'embed', label: 'Встройка YouTube (как Trula) — лучшее качество' },
            { value: 'stream', label: 'Поток через сервер (если встройка не грузится)' },
          ],
          hint: 'встройка: до 4K, не нужен yt-dlp и вход в Google. поток: 360p через наш сервер' },
        { path: 'tracks.maxVideoHeight', label: 'Макс. качество видео, px', type: 'number', hint: '720 — хватает для стрима, меньше нагрузка. Не влияет на режим встройки' },
        { path: 'tracks.allowFiles', label: 'Файлы/локальная папка', type: 'bool' },
        { path: 'tracks.allowOther', label: 'Прочие (yt-dlp)', type: 'bool' },
        { path: 'tracks.localFolder', label: 'Локальная папка с музыкой', hint: 'C:\\Music' },
        { path: 'tracks.ytdlpPath', label: 'Путь к yt-dlp', hint: 'если не в PATH' },
      ],
    },
    {
      title: 'Клипы', icon: 'film', fields: [
        { path: 'clips.autoCreate', label: 'Разрешить !clip из чата', type: 'bool' },
        { path: 'clips.fromDonation', label: 'Клипы из донатов', type: 'bool' },
        { path: 'clips.cooldownSec', label: 'Кулдаун клипов, с', type: 'number' },
      ],
    },
    {
      title: 'Уведомления', icon: 'bell', fields: [
        { path: 'alerts.donationMinAmount', label: 'Мин. сумма доната', type: 'number' },
        { path: 'alerts.durationSec', label: 'Показ доната, с', type: 'number' },
        { path: 'alerts.clipDurationSec', label: 'Показ клипа, с', type: 'number' },
      ],
    },
  ];

  const getPath = (obj, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
  const setPath = (obj, path, value) => {
    const keys = path.split('.');
    let cur = obj;
    for (let i = 0; i < keys.length - 1; i++) {
      if (typeof cur[keys[i]] !== 'object' || cur[keys[i]] === null) cur[keys[i]] = {};
      cur = cur[keys[i]];
    }
    cur[keys[keys.length - 1]] = value;
  };

  function renderSettings() {
    const host = $('#settings');
    if (!S.config) return;
    host.innerHTML = SCHEMA.map((group) => `
      <div class="sgroup" data-group="${esc(group.title)}">
        <h3><i class="sdot" data-color="${group.icon}"></i> ${group.title}</h3>
        ${group.fields.map((f) => {
          const value = getPath(S.config, f.path);
          const id = `f_${f.path.replace(/\./g, '_')}`;
          if (f.type === 'bool') {
            return `<label class="stoggle"><input type="checkbox" id="${id}" data-path="${f.path}" data-type="bool" ${value ? 'checked' : ''} /> ${esc(f.label)}</label>`;
          }
          if (f.type === 'select') {
            const opts = (f.options || []).map((o) =>
              `<option value="${esc(o.value)}" ${String(value) === String(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('');
            return `<label class="sfield"><span class="lbl">${esc(f.label)}</span>
              <select id="${id}" data-path="${f.path}" data-type="string">${opts}</select>
              ${f.hint ? `<small>${esc(f.hint)}</small>` : ''}</label>`;
          }
          if (f.type === 'number') {
            return `<label class="sfield"><span class="lbl">${esc(f.label)}</span>
              <input type="number" id="${id}" data-path="${f.path}" data-type="number" value="${value ?? ''}" /></label>`;
          }
          return `<label class="sfield"><span class="lbl">${esc(f.label)}</span>
            <input type="${f.type === 'password' ? 'password' : 'text'}" id="${id}" data-path="${f.path}" data-type="string" value="${esc(value ?? '')}" />
            ${f.hint ? `<small>${esc(f.hint)}</small>` : ''}</label>`;
        }).join('')}
      </div>`).join('');

    const dxGroup = $('.sgroup[data-group="Донаты"]');
    // проверяем ещё и DonateX-поля: без них группа есть, а кнопок нет
    if (dxGroup && !$('#btnDxProfile')) {
      dxGroup.insertAdjacentHTML('beforeend', `
        <div class="hint" style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn ghost tiny" id="btnDxProfile">Проверить токен DonateX</button>
          <button class="btn ghost tiny" id="btnDxTest">Тестовый донат DonateX</button>
        </div>
        <div class="hint" id="dxOut"></div>`);
      document.getElementById('btnDxProfile')?.addEventListener('click', async () => {
        const out = $('#dxOut');
        if (!out) return;
        out.textContent = 'проверяю…';
        try {
          const { profile } = await SH.api('/api/donatex/profile');
          out.innerHTML = `<span style="color:#8be86a">токен рабочий</span> · ${esc(profile.username || profile.name || profile.channelName || 'канал подключён')}`;
        } catch (err) { out.innerHTML = `<span style="color:#ff5d6c">${esc(err.message)}</span>`; }
      });
      document.getElementById('btnDxTest')?.addEventListener('click', async () => {
        const out = $('#dxOut');
        if (!out) return;
        out.textContent = 'отправляю…';
        try {
          await SH.api('/api/donatex/test', { method: 'POST', body: { username: 'Тестер', amount: 100, message: 'Проверка Stream Hub' } });
          out.innerHTML = '<span style="color:#8be86a">тестовый донат отправлен — ждём событие в хабе</span>';
        } catch (err) { out.innerHTML = `<span style="color:#ff5d6c">${esc(err.message)}</span>`; }
      });
    }

    renderAccounts(host);
    initLoginBridge();
  }

  /** Вход в Twitch: два аккаунта (канал и бот), без Client ID. Показывается всегда. */
  // ── Вход в аккаунты: кнопки вместо токенов ───────────────────────────────
  const ACCOUNTS = [
    { key: 'twitch', name: 'Twitch', hint: 'чат, команды, награды за баллы', color: 'twitch' },
    { key: 'youtube', name: 'YouTube', hint: 'чат и Super Chat', color: 'youtube' },
    { key: 'yandex', name: 'Яндекс.Музыка', hint: 'треки напрямую (нужен вход)', color: 'yandex' },
    { key: 'vk', name: 'ВКонтакте', hint: 'названия треков ВК по ссылке (нужен вход)', color: 'vk' },
    { key: 'kick', name: 'Kick', hint: 'чат и команды', color: 'kick' },
    { key: 'vkplay', name: 'VK Play Live', hint: 'чат (ссылка на канал)', color: 'vkplay' },
    { key: 'donationalerts', name: 'DonationAlerts', hint: 'донаты', color: 'money' },
    { key: 'donatex', name: 'DonateX', hint: 'донаты', color: 'money' },
    { key: 'donatepay', name: 'DonatePay', hint: 'донаты', color: 'money' },
  ];

  function accountStatus(key) {
    const cfg = S.config || {};
    if (key === 'twitch') {
      return {
        on: Boolean(S.adapters.twitch?.connected),
        who: cfg.twitch?.channel || '',
      };
    }
    if (key === 'youtube') {
      return { on: Boolean(S.adapters.youtube?.connected), who: cfg.youtube?.liveId || '' };
    }
    if (key === 'yandex') {
      return { on: Boolean(cfg.yandex?.cookie), who: cfg.yandex?.login || '' };
    }
    if (key === 'vk') {
      return { on: Boolean(S.adapters.vk?.loggedIn), who: S.adapters.vk?.login || '' };
    }
    if (key === 'kick') {
      return { on: Boolean(S.adapters.kick?.connected), who: cfg.kick?.channel || '' };
    }
    if (key === 'vkplay') {
      return { on: Boolean(S.adapters.vkplay?.connected), who: cfg.vkplay?.channelUrl || '' };
    }
    const d = cfg.donations || {};
    if (key === 'donationalerts') return { on: Boolean(d.donationAlerts?.enabled), who: '' };
    if (key === 'donatex') return { on: Boolean(d.donateX?.enabled && d.donateX?.token), who: '' };
    if (key === 'donatepay') return { on: Boolean(d.donatePay?.enabled), who: '' };
    return { on: false, who: '' };
  }

  /** Кнопка «Войти»: в приложении — окно входа, в браузере — подсказка/форма. */
  /** Ошибка заказа: если дело в ВК, объясняем понятно и ведём в аккаунты. */
  function explainTrackError(err) {
    const msg = String(err?.message || '');
    if (/ВКонтакте|ВК Музык|audio\d|ВК не принял/i.test(msg)) {
      return `${msg}\n\nВход во «ВКонтакте» — в Настройках, блок «Вход в аккаунты». `
        + 'Он нужен только для названий треков ВК.';
    }
    return msg;
  }

  async function doLogin(key) {
    // VK Play — не OAuth, а ссылка на канал
    if (key === 'vkplay') {
      const url = window.prompt('Ссылка на ваш канал VK Play Live:', S.config?.vkplay?.channelUrl || '');
      if (!url) return;
      await finishLogin(key, { channel: url.trim() });
      return;
    }

    if (window.HubLogin?.available) {
      // Окно входа только ОТКРЫВАЕТСЯ здесь. Результат придёт отдельным
      // событием 'login-result' (его ловит initLoginBridge), когда окно
      // закроется — с токеном или без.
      // Раньше тут ждали res.ok, которого окно не возвращает, и поэтому
      // ошибка «токен не получен» выскакивала ВСЕГДА, даже при успешном входе.
      const res = await window.HubLogin.open(key);
      if (res?.error) { SH.toast(res.error, 'err'); return; }
      if (res?.opened) {
        SH.toast(`${key}: окно входа открыто — войдите в нём`, 'ok');
        return;
      }
      SH.toast(`${key}: окно входа не открылось`, 'err');
      return;
    }

    // Дальше — только браузер (в приложении сюда не попадаем)
    {
      if (key === 'donatex') {
        const val = window.prompt(
          'DonateX не отдаёт токен автоматически — он лежит на странице кабинета.\n\n'
          + '1. В кабинете: Настройки → API и доступ\n'
          + '2. Нажмите «Показать» у external token и скопируйте его\n'
          + '3. Вставьте сюда',
          '',
        );
        if (val) {
          await finishLogin(key, { token: val.trim() });
          const chk = await SH.api('/api/donations/check', { method: 'POST', body: { platform: 'donatex', token: val.trim() } }).catch((e) => ({ ok: false, error: e.message }));
          if (chk.ok) SH.toast(`DonateX: токен принят${chk.name ? ` (${chk.name})` : ''}`, 'ok');
          else SH.toast(`DonateX: ${chk.error || 'токен не принят'}`, 'err');
        }
        return;
      }

    }

    SH.toast('Вход по кнопке работает в приложении Stream Hub. Здесь можно вставить токен.', 'err');
    showManualToken(key);
  }

  /** Сохранить полученный токен на сервере */
  async function finishLogin(key, payload, { quiet = false } = {}) {
    try {
      const res = await SH.api(`/api/login/${key}`, { method: 'POST', body: payload });
      SH.toast(`${key}: вход выполнен${res.login ? ` (${res.login})` : ''}`, 'ok');
      await loadState();
      renderSettings();
    } catch (err) {
      SH.toast(`${key}: ${err.message}`, 'err');
      if (!quiet) return;
      // ВК: не приняли куки — окно входа уже закрыто, поэтому показываем,
      // куда смотреть дальше, вместо сухого «unauthorized»
      if (key === 'vk') {
        SH.toast('Окно входа закрылось до конца входа. Нажмите «Войти» и дождитесь вашей ленты ВК — '
          + 'пока видна страница логина, куки гостевые.', 'err');
      }
    }
  }

  /** Резервный путь: вставить токен руками (для запуска из браузера) */
  function showManualToken(key) {
    const val = window.prompt(
      `Вход в ${key}\n\nВставьте токен (или cookie), полученный на сайте ${key}.\nЭто разовый шаг — сохранится в настройках.`,
      '',
    );
    if (!val) return;
    const looksCookie = val.includes('=') && val.includes(';');
    finishLogin(key, looksCookie ? { cookie: val } : { token: val });
  }

  /**
   * Вход в Twitch токеном — путь без окна входа, а значит и без 2FA.
   * Токен нужен с правом channel:read:redemptions, иначе награды не работают.
   */
  /**
   * Вход «с наградами». Открывает страницу согласия Twitch, где видно, какие
   * права запрашиваются. Лечит главную проблему: cookie из окна «Войти»
   * наград не даёт, а без channel:manage:redemptions их нельзя создать.
   */
  async function authorizeTwitch() {
    try {
      const res = await SH.api('/api/twitch/authorize', { method: 'POST' });
      const w = window.open(res.url, 'twitch-auth', 'width=560,height=780');
      if (!w) {
        // всплывающее окно заблокировано — показываем ссылку
        SH.toast('Не удалось открыть окно — скопируйте ссылку из подсказки ниже', 'err');
        const out = $('#rewardOut');
        if (out) out.innerHTML = `<a href="${SH.esc(res.url)}" target="_blank" rel="noreferrer">Открыть страницу входа Twitch</a>`;
        return;
      }
      SH.toast('Подтвердите доступ в открывшемся окне Twitch', 'ok');
      // ждём, когда вход завершится, и обновляем состояние
      const timer = setInterval(async () => {
        if (w.closed) {
          clearInterval(timer);
          await loadState();
          renderSettings();
          SH.toast('Проверяю права на награды…', 'ok');
          return;
        }
      }, 700);
    } catch (err) {
      // самая частая причина — нет Client ID/Secret: показываем точную инструкцию
      SH.toast(err.message, 'err');
      const out = $('#rewardOut');
      if (out) {
        out.innerHTML = 'Нужно один раз создать OAuth-приложение: '
          + '<a href="https://dev.twitch.tv/console/apps" target="_blank" rel="noreferrer">dev.twitch.tv/console/apps</a>'
          + ' → Register Your Application, OAuth Redirect URL = '
          + `<code>http://localhost:${location.port || 4555}/api/twitch/callback</code>`
          + ', затем вставьте Client ID и Client Secret в настройках Twitch выше.';
      }
    }
  }

  /**
   * «Как получить токен» — для тех, у кого нет доступа к 2FA.
   *
   * Проблема: Twitch требует 2FA для регистрации OAuth-приложения, а 2FA
   * требует телефон, и SMS в Россию блокируются на стороне Twitch.
   * Поэтому показываем два реальных пути без 2FA и без своего приложения.
   */
  function showTokenHelp() {
    const port = location.port || 4555;
    const back = document.createElement('div');
    back.className = 'ask-back';
    back.innerHTML = `
      <div class="ask-box" style="max-width:640px">
        <h3>Токен для наград без 2FA</h3>
        <p class="muted small">Регистрация OAuth-приложения в Twitch требует 2FA, а 2FA требует
          телефон (SMS в Россию Twitch блокирует). Эти два способа обходятся без приложения.</p>

        <p><b>Способ 1 — официальная программа Twitch CLI</b> (проще всего, 5 минут)</p>
        <ol class="muted small" style="margin:0 0 14px 18px;padding:0">
          <li>Скачайте <a href="https://github.com/twitchdev/twitch-cli/releases" target="_blank" rel="noreferrer">twitch-cli</a> (Windows .exe)</li>
          <li>В командной строке:</li>
        </ol>
        <pre class="ask-inp" style="user-select:all;white-space:pre-wrap">twitch token -u -s "channel:read:redemptions channel:manage:redemptions clips:edit"</pre>
        <p class="muted small">Откроется браузер, нажмите «Authorize». В консоли появится токен —
          скопируйте его и нажмите «Вставить токен».</p>

        <p><b>Способ 2 — приложение со своим Client ID</b> (если есть коллега/друг с 2FA)</p>
        <p class="muted small">Владелец OAuth-приложения может быть другим человеком — награды
          всё равно будут на вашем канале. Впишите его Client ID/Secret и нажмите «Войти (награды)».</p>
        <p class="muted small">Redirect URL для его приложения:
          <code style="user-select:all">http://localhost:${port}/api/twitch/callback</code></p>

        <p class="muted small">Где взять Client ID чужого приложения без создания своего —
          в <a href="https://twitchapps.com/tmi/" target="_blank" rel="noreferrer">twitchapps.com/tmi</a>
          (готовый сервис, выдаёт токен для чата). Для наград его прав не хватает, но для чата — работает.</p>

        <div class="ask-actions">
          <button class="btn ghost" data-no>Закрыть</button>
          <button class="btn" data-yes>Вставить токен</button>
        </div>
      </div>`;
    document.body.appendChild(back);
    const close = () => back.remove();
    back.querySelector('[data-no]').addEventListener('click', close);
    back.querySelector('[data-yes]').addEventListener('click', () => { close(); loginTwitchByToken(); });
    back.addEventListener('click', (e) => { if (e.target === back) close(); });
  }

  async function loginTwitchByToken() {
    const token = await SH.ask({
      title: 'Вход в Twitch по токену',
      hint: 'Подойдёт токен с правом channel:read:redemptions — без него награды за баллы не работают. '
        + 'Как получить — в подсказке под этой кнопкой в чате поддержки.',
      placeholder: 'вставьте токен (можно с oauth: или без)',
      multiline: true,
      okText: 'Войти',
    });
    if (!token) return;

    try {
      const res = await SH.api('/api/twitch/login', { method: 'POST', body: { token: token.trim() } });
      const scopes = (res.scopes || []);
      const hasRewards = scopes.includes('channel:read:redemptions');
      SH.toast(`Twitch: вошли как ${res.login}`, 'ok');
      if (!hasRewards) {
        SH.toast(
          'У этого токена НЕТ права на награды. Награды за баллы работать не будут. '
          + `Выданы права: ${scopes.join(', ') || 'никаких'}`,
          'err',
        );
      }
      await loadState();
      renderSettings();
    } catch (err) {
      SH.toast(`Twitch: ${err.message}`, 'err');
    }
  }

  function renderAccounts(host) {
    const rows = ACCOUNTS.map((a) => {
      const st = accountStatus(a.key);
      return `
        <div class="acc-row" data-acc="${a.key}">
          <span class="acc-dot ${st.on ? 'on' : ''}"></span>
          <div class="acc-name">
            <b>${esc(a.name)}</b>
            <small>${st.on ? `подключено${st.who ? ` · ${esc(st.who)}` : ''}` : esc(a.hint)}</small>
          </div>
          <button class="btn tiny" data-login="${a.key}">${st.on ? 'Перевойти' : 'Войти'}</button>
          ${a.key === 'twitch' ? `<button class="btn tiny" data-authorize="twitch" title="Вход через OAuth: даёт права на награды и клипы">Войти (награды)</button>
            <button class="btn ghost tiny" data-token="twitch">Вставить токен</button>
            <button class="btn ghost tiny" data-token-help="twitch" title="Как получить токен без 2FA">Как получить токен</button>` : ''}
          ${st.on ? `<button class="btn ghost tiny" data-logout="${a.key}">Выйти</button>` : ''}
        </div>`;
    }).join('');

    host.insertAdjacentHTML('beforeend', `
      <div class="sgroup" data-group="Вход в аккаунты">
        <h3><i class="sdot" data-color="twitch"></i> Вход в аккаунты</h3>
        <p class="muted small">Нажмите «Войти» — откроется настоящее окно платформы.
          Введите там логин и пароль как обычно. Пароль никуда не передаётся и не сохраняется:
          приложение получает только токен, который выдаёт сама платформа.</p>
        <div class="acc-list">${rows}</div>
        <p class="hint">Вход по кнопке работает в приложении Stream Hub.
          Если открыли панель в браузере — кнопка предложит вставить токен вручную.</p>
      </div>`);

    host.querySelectorAll('[data-login]').forEach((btn) => {
      btn.addEventListener('click', () => doLogin(btn.dataset.login));
    });

    // Twitch: вход токеном. Нужен, когда окно входа недоступно (2FA)
    // или когда кнопка не смогла забрать токен с нужными правами.
    host.querySelectorAll('[data-token]').forEach((btn) => {
      btn.addEventListener('click', () => loginTwitchByToken());
    });
    // «Войти (награды)»: вход через OAuth-приложение — единственный способ
    // получить права на награды. Обычное окно «Войти» даёт только чат.
    host.querySelectorAll('[data-authorize]').forEach((btn) => {
      btn.addEventListener('click', () => authorizeTwitch());
    });
    host.querySelectorAll('[data-token-help]').forEach((btn) => {
      btn.addEventListener('click', () => showTokenHelp());
    });
    host.querySelectorAll('[data-logout]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await SH.api(`/api/logout/${btn.dataset.logout}`, { method: 'POST' });
          SH.toast(`${btn.dataset.logout}: вышли`, 'ok');
          await loadState(); renderSettings();
        } catch (err) { SH.toast(err.message, 'err'); }
      });
    });
  }

  /**
   * Приём результата из окна входа Electron.
   * ВАЖНО: подписка создаётся один раз за всё время работы панели.
   * Раньше она создавалась при каждой перерисовке настроек и не отписывалась —
   * отсюда пачки одинаковых сообщений «×13» на одно действие.
   */
  let loginBridgeOn = false;
  function initLoginBridge() {
    if (!window.HubLogin?.available) return;
    if (loginBridgeOn) return;
    loginBridgeOn = true;
    window.HubLogin.onResult((payload) => {
      if (!payload) return;
      if (payload.cancelled) {
        // окно закрыли, токен не забрался — это надо озвучить, а не молчать
        const p = payload.platform;
        if (p === 'donatex') {
          const val = window.prompt(
            'DonateX не отдаёт токен автоматически.\n\n'
            + '1. Кабинет → Настройки → API и доступ\n'
            + '2. «Показать» у external token → скопировать\n'
            + '3. Вставить сюда',
            '',
          );
          if (val) finishLogin('donatex', { token: val.trim() });
        } else if (p) {
          // Для Twitch у кнопки входа не хватает прав на награды, а с 2FA она
          // может не сработать вовсе — подсказываем вход токеном.
          const hint = p === 'twitch'
            ? ' Окно закрылось, токен не забран. Для Twitch надёжнее кнопка «Вставить токен».'
            : p === 'vk'
              ? ' Для ВК важно дождаться, пока в окне загрузится лента vk.com: куки выдаются именно после этого.'
              : ' Попробуйте «Войти» ещё раз.';
          SH.toast(`${p}: вход не завершён.${hint}`, 'err');
        }
        return;
      }
      if (payload.error) { SH.toast(payload.error, 'err'); return; }
      // ВАЖНО: раньше отсюда брались только token/cookie/extra, и всё, что окно
      // входа положило рядом (например, куки p + remixsid для ВК), терялось.
      const { platform, token, cookie, extra, done, cancelled, error, ...rest } = payload;
      if (!token && !cookie && platform !== 'vk') {
        SH.toast(`${platform}: токен не получен. ${platform === 'donatex' ? 'Вставьте external token из кабинета (Настройки → API и доступ).' : 'Попробуйте «Войти» ещё раз.'}`, 'err');
        return;
      }
      // ВАЖНО: раньше здесь бодро писалось «токен получен», хотя это означало
      // только «куки вытащены из окна». Принимает ли их сервис — знает лишь
      // сервер. Теперь итог говорит сервер, а не окно входа.
      finishLogin(platform, { token, cookie, ...(extra || {}), ...rest }, { quiet: true });
      if (payload.source) SH.toast(`${platform}: токен получен${src}`, 'ok');
    });
  }

  function collectSettings() {
    const patch = {};
    $$('#settings [data-path]').forEach((input) => {
      const path = input.dataset.path;
      const type = input.dataset.type;
      let value;
      if (type === 'bool') value = input.checked;
      else if (type === 'number') value = Number(input.value) || 0;
      else value = input.value;
      setPath(patch, path, value);
    });
    return patch;
  }

  function initSettings() {
    $$('[data-view-jump]').forEach((b) => b.addEventListener('click', () => {
      const target = b.dataset.viewJump;
      $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.view === target));
      $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${target}`));
      if (target === 'stats') renderStats();
    }));

    $('#btnSaveCfg').addEventListener('click', async () => {
      try {
        const patch = collectSettings();
        const { config } = await SH.api('/api/config', { method: 'PUT', body: patch });
        S.config = config;
        await SH.api('/api/restart', { method: 'POST' });
        SH.toast('Сохранено, адаптеры перезапущены', 'ok');
        renderUrls();
      } catch (err) { SH.toast(err.message, 'err'); }
    });
    $('#btnReloadCfg').addEventListener('click', async () => {
      await loadState();
      renderSettings();
      SH.toast('Настройки перечитаны', 'ok');
    });
    $('#btnRestart').addEventListener('click', async () => {
      try { await SH.api('/api/restart', { method: 'POST' }); SH.toast('Переподключено', 'ok'); }
      catch (err) { SH.toast(err.message, 'err'); }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('#btnStatsRefresh')?.addEventListener('click', () => { renderStats(); SH.toast('Статистика обновлена', 'ok'); });
  });

  // ── модалка оверлеев ─────────────────────────────────────────────────────
  const OVERLAYS = [
    { key: 'overlayChat', name: 'Чат', size: '400 × 800', hint: 'мультичат для зрителей' },
    { key: 'overlayDonate', name: 'Донат-алерт', size: '800 × 400', hint: 'всплывает при донате' },
    { key: 'overlayClips', name: 'Клип-алерт', size: '960 × 600', hint: 'проигрывает клип из доната/команды' },
    { key: 'overlayTracks', name: 'Сейчас играет', size: '420 × 120', hint: 'плашка трека' },
    { key: 'overlayPlayer', name: 'Плеер-источник', size: '320 × 180', hint: 'скрытый источник звука, не выводите в эфир' },
  ];

  function initOverlays() {
    $('#btnOverlays').addEventListener('click', () => {
      $('#overlayModal').classList.add('open');
      $('#ovList').innerHTML = OVERLAYS.map((o) => {
        const url = S.urls[o.key] || '';
        return `<div class="ov-row">
          <div class="ov-name">${o.name} <span>${o.size} · ${o.hint}</span></div>
          <div class="ov-url">
            <code id="u_${o.key}">${esc(url)}</code>
            <button class="btn ghost tiny copy" data-copy="u_${o.key}">копировать</button>
            <a class="btn ghost tiny" href="${esc(url)}" target="_blank" rel="noreferrer">открыть</a>
          </div>
        </div>`;
      }).join('');
      bindCopy();
    });
    $('#closeModal').addEventListener('click', () => $('#overlayModal').classList.remove('open'));
    $('#overlayModal').addEventListener('click', (e) => {
      if (e.target.id === 'overlayModal') e.currentTarget.classList.remove('open');
    });
    bindCopy();
  }

  /** Копирование ссылки плеера-оверлея для OBS. */
  /** yt-dlp: показываем кнопку установки и следим за состоянием. */
  function initYtdlp() {
    const pill = $('#ytdlpState');
    const btn = $('#btnYtdlp');
    if (!pill || !btn) return;

    const refresh = async () => {
      try {
        const { ytdlp } = await SH.api('/api/tracks/detect');
        if (ytdlp) {
          pill.textContent = 'yt-dlp: найден';
          pill.classList.add('ok');
          btn.style.display = 'none';
        } else {
          pill.textContent = 'yt-dlp: не найден (только ссылки, без видео)';
          btn.style.display = '';
        }
      } catch {
        pill.textContent = 'yt-dlp: проверить не удалось';
      }
    };

    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Скачиваю…';
      try {
        const res = await SH.api('/api/ytdlp/install', { method: 'POST' });
        SH.toast(`yt-dlp установлен: ${res.path || 'ok'}`, 'ok');
        await refresh();
      } catch (err) {
        SH.toast(`Не удалось: ${err.message}`, 'err');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Скачать yt-dlp';
      }
    });

    refresh();
    setInterval(refresh, 30000);
  }

  function initPlayerCopy() {
    /** Один обработчик на кнопку: какой адрес и что показать в подсказке */
    const bind = (selector, fallbackPath, toastText) => {
      const btn = $(selector);
      if (!btn) return;
      btn.addEventListener('click', async () => {
        const url = S.urls?.[selector === '#btnCopyPlayerVideo' ? 'overlayPlayerVideo' : 'overlayPlayer']
          || `${location.origin}${fallbackPath}`;
        try {
          await navigator.clipboard.writeText(url);
          const old = btn.textContent;
          btn.textContent = '✓ скопировано';
          SH.toast(`${toastText}${url}`, 'ok');
          setTimeout(() => (btn.textContent = old), 1600);
        } catch {
          SH.toast(`Ссылка: ${url} (скопируйте вручную)`, 'err');
        }
      });
    };

    // видео: размер 960×540, картинка видна
    bind('#btnCopyPlayerVideo', '/overlay/player.html?video=1',
      'Скопировано — это плеер СО ВИДЕО (960×540). Вставьте в OBS как «Браузер»: ');
    // только звук: 320×180, источник скрывается из эфира
    bind('#btnCopyPlayer', '/overlay/player.html',
      'Скопировано — это плеер ТОЛЬКО СО ЗВУКОМ (320×180, скройте из эфира): ');
  }

  function bindCopy() {
    $$('.copy').forEach((btn) => {
      btn.onclick = async () => {
        const el = document.getElementById(btn.dataset.copy);
        const text = el?.textContent || el?.value || '';
        try { await navigator.clipboard.writeText(text); btn.textContent = '✓'; setTimeout(() => (btn.textContent = 'копировать'), 1200); }
        catch { SH.toast('Не удалось скопировать', 'err'); }
      };
    });
  }

  // ── WS ───────────────────────────────────────────────────────────────────
  function onPacket(packet) {
    const { type, payload } = packet;
    switch (type) {
      case 'chat':
        pushChat(payload);
        break;
      case 'donation':
        onDonation(payload);
        break;
      case 'donation-total':
        S.donations = { ...S.donations, ...payload };
        renderDonations();
        break;
      case 'player':
        S.player = payload;
        renderPlayer(); renderQueue();
        break;
      case 'track-added':
        SH.toast(`+ ${payload.title}`, 'ok');
        break;
      case 'track-started':
        refreshPlayer();
        break;
      case 'clip':
        S.clips.unshift(payload);
        S.clips = S.clips.slice(0, 60);
        renderClips();
        SH.toast(`Клип в эфире: ${payload.title || payload.clipId}`, 'ok');
        break;
      case 'adapter':
        setAdapter(payload.platform, payload.state === 'connected', payload.message);
        if (payload.state === 'error') SH.toast(`${payload.platform}: ${payload.message}`, 'err');
        break;
      case 'points':
        SH.api('/api/points').then((r) => { S.pointsTop = r.top; renderPoints(); }).catch(() => {});
        break;
      case 'bot': {
        const line = $('#botLine');
        line.innerHTML = `<b>бот:</b> ${esc(payload.text)}`;
        break;
      }
      case 'error':
        SH.toast(payload.message, 'err');
        break;
      default:
        break;
    }
  }

  function onStatus(state) {
    if (state === 'closed') $('#brandSub').textContent = 'нет связи с ядром…';
    else $('#brandSub').textContent = location.host;
  }

  // ── старт ────────────────────────────────────────────────────────────────
  paintIcons();
  initNav();
  initChat();
  initOverlayPreview();
  initVolume();
  initAudioCheck();
  initDiagnostics();
  initRewards();
  initGoal();
  initPlayerCopy();
  initYtdlp();
  initTracks();
  initDonations();
  initClips();
  initSettings();
  initOverlays();

  SH.connect(onPacket, onStatus);
  loadState().catch((err) => SH.toast(`Не удалось загрузить состояние: ${err.message}`, 'err'));
})();
