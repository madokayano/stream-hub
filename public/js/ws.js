/* Общий клиент: WebSocket с автопереподключением + REST-хелперы */
(function () {
  const SH = (window.SH = window.SH || {});

  SH.api = async function api(path, options = {}) {
    const res = await fetch(path, {
      method: options.method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const json = await res.json().catch(() => ({ ok: false, error: 'Некорректный ответ сервера' }));
    if (!res.ok || json.ok === false) throw new Error(json.error || `HTTP ${res.status}`);
    return json;
  };

  SH.connect = function connect(onPacket, onStatus) {
    let ws;
    let retry = 0;
    let closed = false;

    function open() {
      if (closed) return;
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}/ws`);

      SH._ws = ws;
      ws.onopen = () => {
        retry = 0;
        onStatus?.('open');
      };
      ws.onmessage = (ev) => {
        let packet;
        try { packet = JSON.parse(ev.data); } catch { return; }
        onPacket?.(packet);
      };
      ws.onclose = () => {
        onStatus?.('closed');
        if (closed) return;
        retry = Math.min(retry + 1, 6);
        setTimeout(open, 400 * retry);
      };
      ws.onerror = () => { try { ws.close(); } catch {} };
    }

    open();
    return {
      close() { closed = true; try { ws?.close(); } catch {} },
      get ready() { return ws?.readyState === 1; },
    };
  };

  SH.send = function send(obj) {
    const ws = SH._ws;
    if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; }
    return false;
  };

  SH.esc = function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  };

  SH.linkify = function linkify(text) {
    return SH.esc(text).replace(/(https?:\/\/[^\s<]+)/g, (m) => {
      const url = m.replace(/[.,!?)]+$/, '');
      return `<a href="${url}" target="_blank" rel="noreferrer">${url}</a>`;
    });
  };

  SH.fmtDuration = function fmtDuration(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '—';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const toastSeen = new Map();
  SH.toast = function toast(text, kind = '') {
    const host = document.getElementById('toasts');
    if (!host) return;
    // одинаковые сообщения не копим пачкой: обновляем счётчик
    const key = `${kind}|${text}`;
    const now = Date.now();
    const prev = toastSeen.get(key);
    if (prev && now - prev.at < 8000) {
      prev.count += 1;
      prev.el.textContent = `${text}  ×${prev.count}`;
      clearTimeout(prev.timer);
      prev.timer = setTimeout(() => { prev.el.remove(); toastSeen.delete(key); }, 4200);
      prev.at = now;
      return;
    }
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = text;
    host.appendChild(el);
    // не больше 4 уведомлений одновременно
    while (host.children.length > 4) host.firstElementChild.remove();
    const rec = { el, count: 1, at: now, timer: null };
    rec.timer = setTimeout(() => { el.remove(); toastSeen.delete(key); }, 4200);
    toastSeen.set(key, rec);
  };
})();
