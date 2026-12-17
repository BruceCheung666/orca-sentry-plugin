import { t, fmtDate, LOCALE } from '../i18n.js';
import { append, $, h } from '../core/dom.js';
import { fmtCount } from '../core/format.js';
import { card, iss } from '../core/state.js';
import { REQ, request } from '../core/transport.js';
import { errText } from '../core/errors.js';
import { section } from './issue-sections.js';

// График — вторичный блок: запрос идёт параллельно карточке, не блокирует её и не показывает тост.
const GRAPH_TIMEOUT_MS = 20000;
const GRAPH_SVG_NS = 'http://www.w3.org/2000/svg';
// Ширина корзины и высота шкалы в единицах viewBox: SVG растягивается по ширине (preserveAspectRatio none), текста в нём нет.
const BAR_W = 10;
const BAR_GAP = 2;
const SCALE_H = 100;
const MIN_BAR_H = 2;
const GRAPH_PERIODS = [
  ['1h', 'periods.h1'],
  ['24h', 'periods.h24'],
  ['7d', 'periods.d7'],
  ['14d', 'periods.d14'],
  ['30d', 'periods.d30'],
  ['90d', 'periods.d90'],
];
const GRAPH_METRICS = [
  ['events', 'card.events'],
  ['users', 'card.users'],
];
const GRAPH_UNIT_SECONDS = { m: 60, h: 3600, d: 86400 };
const AXIS_TIME = new Intl.DateTimeFormat(LOCALE, { timeStyle: 'short' });

/** Интервал Sentry (`5m`, `6h`, `1d`) → секунды; непонятное → 0. */
export function intervalSeconds(interval) {
  const m = /^(\d+)([mhd])$/.exec(String(interval));
  return m ? Number(m[1]) * GRAPH_UNIT_SECONDS[m[2]] : 0;
}

/** Верх шкалы: максимум ряда, округлённый вверх до 1/2/5 × 10^n (1…10 для пустого ряда). */
export function niceMax(max) {
  const v = Math.max(1, Number(max) || 0);
  const pow = 10 ** Math.floor(Math.log10(v));
  const step = [1, 2, 5, 10].find((s) => v <= s * pow);
  return step * pow;
}

/** Ряд [[ts, n]…] → столбики { i, ts, value, x, y, w, h } во viewBox `${points × BAR_W} × SCALE_H`; top — верх шкалы. */
export function barsOf(points) {
  const top = niceMax(Math.max(0, ...points.map((p) => p[1])));
  const bars = points.map(([ts, value], i) => {
    const bh = value > 0 ? Math.max(MIN_BAR_H, (value / top) * SCALE_H) : 0;
    return { i, ts, value, x: i * BAR_W + BAR_GAP / 2, y: SCALE_H - bh, w: BAR_W - BAR_GAP, h: bh };
  });
  return { top, bars };
}

/** Индекс корзины под курсором: x — смещение от левого края графика, width — его ширина; вне графика → -1. */
export function bucketAt(x, width, count) {
  if (!(width > 0) || count <= 0 || x < 0 || x > width) {
    return -1;
  }
  return Math.min(count - 1, Math.floor((x / width) * count));
}

// Корзины Sentry выровнены по полуночи UTC: даты от 6 ч — в UTC, иначе западнее UTC дата съезжает на день.
const UTC = { timeZone: 'UTC' };
const DAY = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', ...UTC });
const DAY_SHORT = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', ...UTC });

/** Метка корзины: интервал в сутки и больше — только дата, иначе дата и время; секунды Sentry → мс. */
export function fmtBucket(ts, interval) {
  const ms = ts * 1000;
  return intervalSeconds(interval) < GRAPH_UNIT_SECONDS.d ? fmtDate(ms) : DAY.format(new Date(ms));
}

// Подпись оси: до 6 ч — время, дальше — день и месяц (крупные корзины по часам не различить).
function fmtAxis(ts, interval) {
  const fmt = intervalSeconds(interval) < 6 * GRAPH_UNIT_SECONDS.h ? AXIS_TIME : DAY_SHORT;
  return fmt.format(new Date(ts * 1000));
}

const graphSvg = (tag, attrs) => {
  const el = document.createElementNS(GRAPH_SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
};

// Данные живут, пока открыта та же issue: возврат из списка не перезапрашивает, обновление — перезапрашивает.
const graph = { key: null, period: null, category: null, metric: 'events', data: null, error: null, seq: 0 };
const graphKey = () => `${card.connId}|${card.issueId}`;

const graphCount = (metric, n) =>
  t(metric === 'users' ? 'card.graphUsersCount' : 'card.graphEventsCount', { count: n });

function plotView(data, metric) {
  const points = data[metric];
  const { top, bars } = barsOf(points);
  const svg = graphSvg('svg', {
    class: 'graph-svg',
    viewBox: `0 0 ${points.length * BAR_W} ${SCALE_H}`,
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
  });
  for (const y of [0, SCALE_H / 2]) {
    svg.append(graphSvg('line', { class: 'graph-grid', x1: 0, x2: points.length * BAR_W, y1: y, y2: y }));
  }
  const rects = bars.map((b) =>
    graphSvg('rect', { class: 'graph-bar', x: b.x, y: b.y, width: b.w, height: b.h, rx: 1 }),
  );
  svg.append(
    graphSvg('line', { class: 'graph-base', x1: 0, x2: points.length * BAR_W, y1: SCALE_H, y2: SCALE_H }),
    ...rects,
  );

  const tip = h('div', { class: 'graph-tip', 'aria-live': 'polite', hidden: true });
  // Метка без числа: итог пользователей может быть неизвестен (events/ не ответил) — «0» был бы ложью.
  const known = Number.isFinite(graphTotal(data, metric));
  const wrap = h('div', {
    class: 'graph-plot',
    tabindex: '0',
    role: 'group',
    'aria-label': known ? `${t('card.graph')}: ${graphCount(metric, graphTotal(data, metric))}` : t('card.graph'),
  });
  let hot = -1;
  const show = (i) => {
    rects[hot]?.classList.remove('hot');
    hot = i;
    tip.hidden = i < 0;
    if (i < 0) {
      return;
    }
    rects[i].classList.add('hot');
    tip.replaceChildren(
      h('b', null, graphCount(metric, bars[i].value)),
      h('span', null, fmtBucket(bars[i].ts, data.interval)),
    );
    // Зажим 15–85%: подсказка не уезжает за край карточки у первого и последнего столбика.
    tip.style.left = `${Math.min(85, Math.max(15, ((i + 0.5) / bars.length) * 100))}%`;
  };
  wrap.addEventListener('pointermove', (e) => {
    const r = wrap.getBoundingClientRect();
    show(bucketAt(e.clientX - r.left, r.width, bars.length));
  });
  wrap.addEventListener('pointerleave', () => show(-1));
  wrap.addEventListener('blur', () => show(-1));
  wrap.addEventListener('keydown', (e) => {
    const last = bars.length - 1;
    const next = {
      ArrowLeft: hot < 0 ? last : hot - 1,
      ArrowRight: hot < 0 ? 0 : hot + 1,
      Home: 0,
      End: last,
    }[e.key];
    if (next !== undefined) {
      e.preventDefault();
      show(Math.min(last, Math.max(0, next)));
    }
  });
  wrap.append(svg, h('span', { class: 'graph-ymax dim' }, fmtCount(top)), tip);

  const mid = points[Math.floor(points.length / 2)][0];
  const axis = h(
    'div',
    { class: 'graph-axis dim', 'aria-hidden': 'true' },
    h('span', null, fmtAxis(points[0][0], data.interval)),
    points.length > 2 && h('span', null, fmtAxis(mid, data.interval)),
    h('span', null, fmtAxis(points.at(-1)[0], data.interval)),
  );
  return [wrap, axis];
}

function graphTotal(data, metric) {
  const v = data.totals?.[metric];
  return Number.isFinite(v) ? v : null;
}

function chartView() {
  const data = graph.data;
  if (!data) {
    return h('div', { class: 'graph-skel', 'aria-hidden': 'true' });
  }
  const metric = graph.metric;
  const total = graphTotal(data, metric);
  // Пустой ряд и нулевые корзины одинаково «нет событий»: рамка без столбиков ничего не говорит.
  const empty = data[metric].every((p) => p[1] === 0);
  return [
    h('div', { class: 'graph-total' }, total === null ? '—' : graphCount(metric, total)),
    empty
      ? h('p', { class: 'hint', role: 'status' }, t(metric === 'users' ? 'card.graphNoUsers' : 'card.graphNoEvents'))
      : plotView(data, metric),
  ];
}

function graphControls(chart) {
  const tabs = GRAPH_METRICS.map(([metric, key]) => {
    const btn = h(
      'button',
      {
        class: 'graph-tab',
        type: 'button',
        'aria-pressed': String(graph.metric === metric),
        onClick: () => {
          graph.metric = metric;
          for (const el of tabs) {
            el.setAttribute('aria-pressed', String(el === btn));
          }
          // chartView возвращает вложенный массив (plot: [график, ось]) — append разворачивает на любую глубину.
          clear(chart);
          append(chart, chartView());
        },
      },
      t(key),
    );
    return btn;
  });
  const select = h(
    'select',
    {
      class: 'filter graph-period',
      title: t('issues.period'),
      'aria-label': t('issues.period'),
      onChange: () => {
        graph.period = select.value;
        loadGraph({ refocus: true });
      },
    },
    GRAPH_PERIODS.map(([value, key]) => h('option', { value, selected: value === graph.period }, t(key))),
  );
  const wrapped = h('span', { class: 'filter-wrap' }, select, icon('chevron', 12));
  return h('div', { class: 'graph-bar-row' }, h('div', { class: 'graph-tabs', role: 'group' }, tabs), wrapped);
}

// Ошибка самой issue уже на экране — вторую строку про график не показываем.
function graphView() {
  if (graph.key !== graphKey() || card.issueError) {
    return null;
  }
  if (graph.error) {
    // Период остаётся над ошибкой: сменить период — повторить попытку без перезагрузки карточки.
    const msg = h('p', { class: 'hint', role: 'status' }, t('card.graphFailed', { error: errText(graph.error) }));
    return section('graph', t('card.graph'), [graphControls(h('div', { class: 'graph-chart' })), msg]);
  }
  const chart = h('div', { class: 'graph-chart' }, chartView());
  return section('graph', t('card.graph'), [graphControls(chart), chart]);
}

export function renderGraph() {
  const el = $('.graph-slot');
  if (el) {
    el.replaceChildren(...[graphView()].filter(Boolean));
  }
  // issue пришла позже графика и оказалась не error — ряды из errors пусты, перезапрашиваем с её категорией.
  const category = card.issue?.category;
  if (graph.key === graphKey() && category && category !== 'error' && graph.category !== category) {
    loadGraph();
  }
}

/** Слот графика в карточке: рисуется из состояния модуля, перерисовывается по приходу ответа. */
export function graphSlot() {
  const el = h('div', { class: 'graph-slot' });
  const view = graphView();
  if (view) {
    el.append(view);
  }
  return el;
}

/** Грузит ряды текущей issue за выбранный период (по умолчанию — период списка). Устаревший ответ отбрасывается. */
export async function loadGraph(opts = {}) {
  const key = graphKey();
  const seq = ++graph.seq;
  // Другая issue — чистый лист и период списка; обновление той же issue оставляет период и данные до ответа.
  if (graph.key !== key) {
    Object.assign(graph, { key, period: iss.filters.statsPeriod, data: null, error: null });
  } else if (graph.data && graph.data.period !== graph.period) {
    graph.data = null;
  }
  graph.error = null;
  // Категорию знает issues.get (идёт параллельно): воркер по ней выбирает dataset; пока неизвестна — errors.
  // Ставится до renderGraph: тот сверяет её с issue и иначе перезапустил бы загрузку рекурсивно.
  graph.category = card.issue?.category ?? null;
  renderGraph();
  if (opts.refocus) {
    $('.graph-period')?.focus();
  }
  try {
    const input = {
      connectionId: card.connId,
      issueId: card.issueId,
      statsPeriod: graph.period,
      issueCategory: graph.category,
    };
    const r = await request(REQ.issuesStats, input, GRAPH_TIMEOUT_MS);
    if (seq === graph.seq) {
      Object.assign(graph, { data: r, error: null });
    }
  } catch (e) {
    if (seq === graph.seq) {
      Object.assign(graph, { data: null, error: e });
    }
  }
  // renderGraph пересоздаёт панель управления — фокус возвращаем в новый селектор периода, а не в отсоединённый.
  if (seq === graph.seq) {
    renderGraph();
    if (opts.refocus) {
      $('.graph-period')?.focus();
    }
  }
}
