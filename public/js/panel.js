/* Панель управления Stream Hub */
(() => {
  const S = {
    config: null,
    urls: {},
    chat: [],
    filters: new Set(['twitch', 'youtube', 'kick', 'trovo', 'vkplay', 'manual']),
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
    twitch: 'Twitch', youtube: 'YouTube', kick: 'Kick', trovo: 'Trovo', vkplay: 'VK Play',
    manual: 'панель', demo: 'демо', test: 'тест', donatex: 'DonateX', donationalerts: 'DonationAlerts',
    donatepay: 'DonatePay', webhook: 'вебхук',
  };

  // ── навигация ────────────────────────────────────────────────────────────
  function initNav() {
    $$('#nav .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('#nav .nav-item').forEach((b) => b.classList.toggle('active', b === btn));
        $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${btn.dataset.view}`));
        if (btn.dataset.view === 'settings') renderSettings();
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
    renderClips();
    renderPoints();
    renderUrls();
    renderFilters();
  }

  function renderUrls() {
    $('#urlDonate').textContent = S.urls.overlayDonate || '—';
    $('#urlClips').textContent = S.urls.overlayClips || '—';
    $('#brandSub').textContent = location.host;
    const cmd = S.config?.points;
    if (cmd) {
      $('#cmdList').textContent = [cmd.commandTrack, cmd.commandClip, cmd.commandPoints, cmd.commandQueue, cmd.commandSkip, cmd.commandTop].join(' · ');
    }
  }

  // ── адаптеры ─────────────────────────────────────────────────────────────
  function renderAdapters() {
    const host = $('#adapters');
    const rows = [
      { key: 'twitch', label: 'Twitch', note: S.adapters.twitch?.hasToken ? 'токен есть' : 'аноним' },
      { key: 'youtube', label: 'YouTube' },
      { key: 'kick', label: 'Kick' },
      { key: 'trovo', label: 'Trovo' },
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
    const platforms = ['twitch', 'youtube', 'kick', 'trovo', 'vkplay', 'manual'];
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
      $('#npArtist').textContent = `${cur.artist || cur.source || ''} · заказал ${cur.requestedBy}${cur.via === 'donation' ? ' (донат)' : cur.via === 'points' ? ' (баллы)' : ''}`;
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
      } catch (err) { SH.toast(err.message, 'err'); }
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
        await SH.api('/api/clips/create', { method: 'POST', body: { user: 'стример' } });
        SH.toast('Клип создан', 'ok');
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

  function initPoints() {
    $('#pointsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await SH.api('/api/points', {
          method: 'POST',
          body: { platform: $('#ptPlatform').value, user: $('#ptUser').value.trim(), amount: Number($('#ptAmount').value) },
        });
        const { top } = await SH.api('/api/points');
        S.pointsTop = top; renderPoints();
        SH.toast('Баллы начислены', 'ok');
      } catch (err) { SH.toast(err.message, 'err'); }
    });
  }

  // ── настройки ────────────────────────────────────────────────────────────
  const SCHEMA = [
    {
      title: 'Twitch', icon: 'twitch', fields: [
        { path: 'twitch.enabled', label: 'Включить', type: 'bool' },
        { path: 'twitch.channel', label: 'Канал', hint: 'логин, без #' },
        { path: 'twitch.username', label: 'Бот-аккаунт (логин)', hint: 'для отправки сообщений в чат' },
        { path: 'twitch.oauth', label: 'OAuth токен', type: 'password', hint: 'oauth:xxxx — чат и команды' },
        { path: 'twitch.clientId', label: 'Client-Id', hint: 'для клипов и OAuth-входа' },
        { path: 'twitch.clientSecret', label: 'Client Secret', type: 'password' },
      ],
    },
    {
      title: 'YouTube', icon: 'youtube', fields: [
        { path: 'youtube.enabled', label: 'Включить', type: 'bool' },
        { path: 'youtube.liveId', label: 'ID трансляции', hint: 'из ссылки watch?v=… или /live/…' },
      ],
    },
    { title: 'Kick', icon: 'kick', fields: [{ path: 'kick.enabled', label: 'Включить', type: 'bool' }, { path: 'kick.channel', label: 'Канал (slug)' }] },
    { title: 'Trovo', icon: 'trovo', fields: [{ path: 'trovo.enabled', label: 'Включить', type: 'bool' }, { path: 'trovo.channelId', label: 'Channel ID' }, { path: 'trovo.clientId', label: 'Client-Id' }] },
    {
      title: 'VK Play Live', icon: 'vkplay', fields: [
        { path: 'vkplay.enabled', label: 'Включить', type: 'bool' },
        { path: 'vkplay.channelUrl', label: 'URL канала' },
        { path: 'vkplay.wsUrl', label: 'WS моста', hint: 'если есть свой скрейпер/бот (ws://…)' },
      ],
    },
    {
      title: 'Донаты', icon: 'money', fields: [
        { path: 'donations.donationAlerts.enabled', label: 'DonationAlerts включить', type: 'bool' },
        { path: 'donations.donationAlerts.token', label: 'DA token', type: 'password' },
        { path: 'donations.donatePay.enabled', label: 'DonatePay включить', type: 'bool' },
        { path: 'donations.donatePay.token', label: 'DonatePay token', type: 'password' },
        { path: 'donations.donateX.enabled', label: 'DonateX включить', type: 'bool' },
        { path: 'donations.donateX.token', label: 'DonateX token', type: 'password', hint: 'кабинет → Настройки → API и доступ' },
        { path: 'donations.pollSeconds', label: 'Интервал опроса, с', type: 'number' },
        { path: 'donations.webhookSecret', label: 'Webhook secret', type: 'password', hint: 'POST /api/webhook/donation' },
      ],
    },
    {
      title: 'Баллы и цены', icon: 'star', fields: [
        { path: 'points.enabled', label: 'Начислять баллы', type: 'bool' },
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
    if (dxGroup) {
      dxGroup.insertAdjacentHTML('beforeend', `
        <div class="hint" style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn ghost tiny" id="btnDxProfile">Проверить токен DonateX</button>
          <button class="btn ghost tiny" id="btnDxTest">Тестовый донат DonateX</button>
        </div>
        <div class="hint" id="dxOut"></div>`);
      $('#btnDxProfile').addEventListener('click', async () => {
        const out = $('#dxOut');
        out.textContent = 'проверяю…';
        try {
          const { profile } = await SH.api('/api/donatex/profile');
          out.innerHTML = `<span style="color:#8be86a">токен рабочий</span> · ${esc(profile.username || profile.name || profile.channelName || 'канал подключён')}`;
        } catch (err) { out.innerHTML = `<span style="color:#ff5d6c">${esc(err.message)}</span>`; }
      });
      $('#btnDxTest').addEventListener('click', async () => {
        const out = $('#dxOut');
        out.textContent = 'отправляю…';
        try {
          await SH.api('/api/donatex/test', { method: 'POST', body: { username: 'Тестер', amount: 100, message: 'Проверка Stream Hub' } });
          out.innerHTML = '<span style="color:#8be86a">тестовый донат отправлен — ждём событие в хабе</span>';
        } catch (err) { out.innerHTML = `<span style="color:#ff5d6c">${esc(err.message)}</span>`; }
      });
    }

    renderTwitchLogin(host);
  }

  /** Вход в Twitch: два аккаунта (канал и бот), без Client ID. Показывается всегда. */
  function renderTwitchLogin(host) {
    const channel = S.config?.twitch?.channel || '';
    const bot = S.config?.twitch?.username || '';
    const hasChannelToken = Boolean(S.adapters.twitch?.hasToken);

    host.insertAdjacentHTML('beforeend', `
      <div class="sgroup" data-group="Вход в Twitch">
        <h3><i class="sdot" data-color="twitch"></i> Вход в Twitch</h3>
        <p class="muted small">Никаких Client-Id и секретов. Нажмите «Открыть Twitch», разрешите доступ,
          скопируйте ACCESS TOKEN и вставьте в поле — канал и логин подставятся сами.</p>

        <div class="tw-row">
          <div class="tw-role">${hasChannelToken ? '🟢' : '⚪'} <b>Канал</b>
            <small class="muted">${channel ? esc(channel) : 'не подключён'}</small></div>
          <button class="btn ghost tiny" id="btnTwOpenChannel">Открыть Twitch</button>
          <input id="twTokenChannel" type="password" placeholder="вставить токен канала" autocomplete="off" />
          <button class="btn tiny" id="btnTwLoginChannel">Войти</button>
        </div>

        <div class="tw-row" style="margin-top:8px">
          <div class="tw-role">⚪ <b>Бот</b>
            <small class="muted">${bot ? esc(bot) : 'не обязателен'}</small></div>
          <button class="btn ghost tiny" id="btnTwOpenBot">Открыть Twitch</button>
          <input id="twTokenBot" type="password" placeholder="токен бота (можно тот же аккаунт)" autocomplete="off" />
          <button class="btn tiny" id="btnTwLoginBot">Войти</button>
        </div>

        <p class="hint" style="margin-top:8px">
          <b>Канал</b> — аккаунт, с которого стримите: читает чат, пишет от вашего имени.<br>
          <b>Бот</b> — не обязателен: второй аккаунт, чтобы ответы на команды шли от него.
        </p>
        <div id="twLoginOut" class="hint"></div>
      </div>`);

    const AUTH_URL = 'https://twitchtokengenerator.com/?scope=chat%3Aread+chat%3Aedit+clips%3Aedit+channel%3Aread%3Aredemptions';
    const openAuth = () => window.open(AUTH_URL, '_blank', 'noreferrer');
    $('#btnTwOpenChannel').addEventListener('click', openAuth);
    $('#btnTwOpenBot').addEventListener('click', openAuth);

    const doLogin = async (role) => {
      const input = role === 'bot' ? $('#twTokenBot') : $('#twTokenChannel');
      const token = input.value.trim();
      if (!token) return SH.toast('Сначала вставьте токен', 'err');
      const btn = role === 'bot' ? $('#btnTwLoginBot') : $('#btnTwLoginChannel');
      btn.disabled = true; btn.textContent = 'Проверяю…';
      try {
        const res = await SH.api('/api/twitch/login', { method: 'POST', body: { token, role } });
        const scopes = (res.scopes || []).join(', ') || '—';
        $('#twLoginOut').innerHTML = `✅ Вошли как <b>${esc(res.login)}</b> (${role === 'bot' ? 'бот' : 'канал'}).
          Права: ${esc(scopes)}. Канал: <b>${esc(res.channel || '—')}</b>, пишет как <b>${esc(res.username || '—')}</b>`;
        SH.toast(`Twitch: вошли как ${res.login}`, 'ok');
        input.value = '';
        await loadState();
        renderSettings();
      } catch (err) {
        $('#twLoginOut').innerHTML = `❌ ${esc(err.message)}`;
        SH.toast(err.message, 'err');
      } finally { btn.disabled = false; btn.textContent = 'Войти'; }
    };
    $('#btnTwLoginChannel').addEventListener('click', () => doLogin('channel'));
    $('#btnTwLoginBot').addEventListener('click', () => doLogin('bot'));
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
    const btn = $('#btnCopyPlayer');
    if (!btn) return;
    btn.addEventListener('click', async () => {
      const url = S.urls?.overlayPlayer || `${location.origin}/overlay/player.html`;
      try {
        await navigator.clipboard.writeText(url);
        const old = btn.textContent;
        btn.textContent = '✓ скопировано';
        SH.toast('Ссылка плеера скопирована — вставьте её в OBS как источник «Браузер»', 'ok');
        setTimeout(() => (btn.textContent = old), 1600);
      } catch {
        SH.toast(`Ссылка: ${url} (скопируйте вручную)`, 'err');
      }
    });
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
  initPlayerCopy();
  initYtdlp();
  initTracks();
  initDonations();
  initClips();
  initPoints();
  initSettings();
  initOverlays();

  SH.connect(onPacket, onStatus);
  loadState().catch((err) => SH.toast(`Не удалось загрузить состояние: ${err.message}`, 'err'));
})();
