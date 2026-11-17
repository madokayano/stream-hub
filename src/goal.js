'use strict';
/**
 * Полоска донатов (goal bar).
 * Считает, сколько собрано по выбранному режиму, и отдаёт всё, что нужно
 * оверлею: сумму, цель, процент и стиль. Стиль целиком в конфиге, поэтому
 * настраивается без пересборки.
 */

const DEFAULTS = {
  enabled: true,
  title: 'Цель стрима',
  mode: 'today',          // today | week | month | total | custom
  target: 5000,           // сколько нужно собрать
  customCurrent: 0,       // «собрано» для режима custom
  // — оформление —
  accent: '#a970ff',      // начало градиента заливки
  accent2: '#ff4fa3',     // конец градиента
  bg: 'rgba(13, 14, 19, 0.78)',
  trackBg: 'rgba(20, 22, 30, 0.62)',
  showGhost: true,
  ghostOpacity: 0.3,
  showKnob: true,
  trackBorder: true,
  trackBorderColor: 'rgba(255, 255, 255, 0.16)',
  border: 'rgba(255, 255, 255, 0.14)',
  textColor: '#ffffff',
  mutedColor: 'rgba(255, 255, 255, 0.66)',
  height: 34,             // толщина полоски, px
  radius: 999,            // скругление
  fontSize: 15,
  fontFamily: 'Inter, Segoe UI, system-ui, sans-serif',
  barHeight: 14,          // толщина самой заливки внутри подложки
  // — что показывать —
  showPercent: true,
  showTarget: true,
  labelMode: 'both',      // money | percent | both
  showTitle: true,
  showTop: false,         // подпись топ-донатера справа
  // — поведение —
  animate: true,
  glow: true,
  stripes: false,         // «полосатая» заливка
  celebrate: true,        // эффект при достижении цели
  currency: '₽',
};

function cfgOf(state) {
  const raw = state.config.goal || {};
  return { ...DEFAULTS, ...raw };
}

/** Сколько собрано по выбранному режиму */
function currentFor(state, donations, cfg) {
  const now = Date.now();
  const dayMs = 86400000;
  const list = (donations.history || []).filter(
    (d) => d.currency === 'RUB' || d.currency === '₽' || !d.currency,
  );
  const sum = (arr) => arr.reduce((a, d) => a + (Number(d.amount) || 0), 0);

  switch (cfg.mode) {
    case 'week':
      return sum(list.filter((d) => now - d.ts < 7 * dayMs));
    case 'month':
      return sum(list.filter((d) => now - d.ts < 30 * dayMs));
    case 'total':
      return sum(list);
    case 'custom':
      return Number(cfg.customCurrent) || 0;
    case 'today':
    default:
      return sum(list.filter((d) => now - d.ts < dayMs));
  }
}

/** Готовый срез для оверлея и панели */
function snapshot(state, donations) {
  const cfg = cfgOf(state);
  const current = Math.round(currentFor(state, donations, cfg));
  const target = Math.max(1, Number(cfg.target) || 1);
  const percent = Math.max(0, Math.min(100, (current / target) * 100));
  const reached = current >= target;

  // топ-донатер (за всё время) — для подписи справа
  let top = null;
  if (cfg.showTop) {
    const byUser = {};
    for (const d of donations.history || []) {
      const u = d.user || 'аноним';
      byUser[u] = (byUser[u] || 0) + (Number(d.amount) || 0);
    }
    const best = Object.entries(byUser).sort((a, b) => b[1] - a[1])[0];
    if (best) top = { user: best[0], amount: best[1] };
  }

  return {
    config: cfg,
    current,
    target,
    percent,
    rest: Math.max(0, target - current),
    reached,
    top,
    modeLabel: {
      today: 'за сегодня',
      week: 'за неделю',
      month: 'за месяц',
      total: 'за всё время',
      custom: 'вручную',
    }[cfg.mode] || '',
  };
}

module.exports = { snapshot, cfgOf, DEFAULTS };
