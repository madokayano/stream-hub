'use strict';
/**
 * EventBus + WebSocket-хаб.
 * Всё, что происходит в ядре (чат, донаты, треки, клипы), улетает всем клиентам:
 * панели управления и OBS-оверлеям.
 */
const { EventEmitter } = require('events');

class Bus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(100);
    this.log = [];
    this.overlayState = { current: null, queue: [] };
  }

  /** Отправить событие всем: {type, payload} */
  emitEvent(type, payload = {}) {
    const packet = { type, payload, ts: Date.now() };
    if (type === 'chat') {
      this.log.push(packet);
      if (this.log.length > 400) this.log = this.log.slice(-400);
    }
    this.emit('packet', packet);
    return packet;
  }

  recentChat(limit = 60) {
    return this.log.filter((p) => p.type === 'chat').slice(-limit);
  }
}

function attachWebSocket(server, bus) {
  const { WebSocketServer } = require('ws');
  const wss = new WebSocketServer({ server, path: '/ws' });

  const clients = new Set();
  wss.on('connection', (ws, req) => {
    clients.add(ws);
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));

    ws.send(JSON.stringify({ type: 'hello', payload: { role: 'client', ts: Date.now() } }));
    for (const packet of bus.recentChat(60)) ws.send(JSON.stringify(packet));
    ws.send(JSON.stringify({ type: 'overlay', payload: bus.overlayState }));
    // новому клиенту сразу отдаём актуальное состояние плеера:
    // оверлей/плеер должен подхватить текущий трек, даже если он начался раньше
    if (typeof bus.snapshotProvider === 'function') {
      try {
        ws.send(JSON.stringify({ type: 'player', payload: bus.snapshotProvider(), ts: Date.now() }));
      } catch { /* ignore */ }
    }

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      bus.emit('client-message', msg, ws);
    });
    ws.on('close', () => clients.delete(ws));
  });

  const interval = setInterval(() => {
    for (const ws of clients) {
      if (!ws.isAlive) { ws.terminate(); clients.delete(ws); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch { /* ignore */ }
    }
  }, 30000);
  interval.unref?.();

  bus.on('packet', (packet) => {
    const data = JSON.stringify(packet);
    for (const ws of clients) {
      if (ws.readyState === 1) {
        try { ws.send(data); } catch { /* ignore */ }
      }
    }
  });

  return { wss, clients, close: () => wss.close() };
}

module.exports = { Bus, attachWebSocket };
