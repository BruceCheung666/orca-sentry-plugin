import { t, fmtNumber } from '../i18n.js';
import { $, clear, h, icon } from '../core/dom.js';
import { card } from '../core/state.js';
import { REQ, request } from '../core/transport.js';
import { errText } from '../core/errors.js';
import { section } from './issue-sections.js';

// Теги — вторичная секция: запрос идёт параллельно карточке, не блокирует её и не показывает тост.
const TAGS_TIMEOUT_MS = 20000;
const COLLAPSED_TAGS = 6;
// Порядок тегов задаёт воркер (worker/issues.mjs): панель рисует как пришло.
// Классы целиком, не шаблоном: оттенки r0…r4 живут в CSS, а build/тест стилей ищет имена в литералах.
const SEG_CLASS = ['r0', 'r1', 'r2', 'r3', 'r4'];
let uid = 0;

/** Доли значений тега от всех событий с этим тегом: { values: [{ value, count, pct }], restPct } (restPct — вне топа). */
export function tagShares(tag) {
  const sum = tag.top.reduce((n, v) => n + v.count, 0);
  const total = Math.max(Number(tag.totalValues) || 0, sum);
  const values = tag.top.map((v) => ({ value: v.value, count: v.count, pct: (v.count / total) * 100 }));
  return { values, restPct: Math.max(0, 100 - values.reduce((n, v) => n + v.pct, 0)) };
}

const PERCENT = { style: 'percent', maximumFractionDigits: 0 };

/** «42%» (в ru «42 %»); меньше процента — «<1%», а не 0%; 100% только когда значение единственное. */
export function fmtPct(pct) {
  const r = Math.round(pct);
  if (r < 1) {
    return `<${fmtNumber(0.01, PERCENT)}`;
  }
  return fmtNumber((pct >= 100 ? 100 : Math.min(r, 99)) / 100, PERCENT);
}

// Данные карточки живут, пока открыта та же issue: возврат из списка не перезапрашивает, обновление — перезапрашивает.
const dist = { key: null, tags: null, error: null, seq: 0 };
const cardKey = () => `${card.connId}|${card.issueId}`;

function barSegment(share, i) {
  const el = h('span', { class: `tagdist-seg ${SEG_CLASS[Math.min(i, SEG_CLASS.length - 1)]}` });
  el.style.width = `${share.pct}%`;
  return el;
}

function valueRow(v, i) {
  const label = h('span', { class: 'tagdist-val ellipsis', title: v.value }, v.value);
  const pct = h('span', { class: 'tagdist-pct' }, fmtPct(v.pct));
  const bar = h('span', { class: 'tagdist-mini', 'aria-hidden': 'true' }, barSegment(v, i));
  return h(
    'li',
    { class: 'tagdist-row' },
    label,
    h('span', { class: 'tagdist-cnt dim' }, fmtNumber(v.count)),
    pct,
    bar,
  );
}

function tagRow(tag) {
  const { values, restPct } = tagShares(tag);
  const lead = values[0];
  const bar = h(
    'span',
    { class: 'tagdist-bar', 'aria-hidden': 'true' },
    values.slice(0, SEG_CLASS.length).map(barSegment),
  );
  const list = h('ul', { id: `tagdist-values-${++uid}`, class: 'tagdist-values', hidden: true }, values.map(valueRow));
  if (restPct >= 1) {
    list.append(
      h(
        'li',
        { class: 'tagdist-row dim' },
        h('span', { class: 'tagdist-val ellipsis' }, t('card.tagDistOther')),
        h('span', { class: 'tagdist-cnt' }),
        h('span', { class: 'tagdist-pct' }, fmtPct(restPct)),
      ),
    );
  }
  const btn = h(
    'button',
    {
      class: 'tagdist-head',
      type: 'button',
      'aria-expanded': 'false',
      'aria-controls': list.id,
      title: tag.key,
      onClick: () => {
        list.hidden = !list.hidden;
        btn.setAttribute('aria-expanded', String(!list.hidden));
      },
    },
    icon('chevron', 12),
    h('span', { class: 'tagdist-name ellipsis' }, tag.name || tag.key),
    bar,
    h(
      'span',
      { class: 'tagdist-lead ellipsis', title: lead.value },
      t('card.tagDistLead', { pct: fmtPct(lead.pct), value: lead.value }),
    ),
  );
  return h('div', { class: 'tagdist-tag' }, btn, list);
}

function body(tags) {
  const rows = tags.map(tagRow);
  if (rows.length <= COLLAPSED_TAGS) {
    return rows;
  }
  const rest = h(
    'div',
    { id: `tagdist-rest-${++uid}`, class: 'tagdist-rest', hidden: true },
    rows.slice(COLLAPSED_TAGS),
  );
  const more = h('button', {
    class: 'tagdist-more',
    type: 'button',
    'aria-expanded': 'false',
    'aria-controls': rest.id,
  });
  const sync = () => {
    more.setAttribute('aria-expanded', String(!rest.hidden));
    more.textContent = rest.hidden
      ? t('card.tagDistMore', { count: rows.length - COLLAPSED_TAGS })
      : t('card.tagDistLess');
  };
  more.addEventListener('click', () => {
    rest.hidden = !rest.hidden;
    sync();
  });
  sync();
  return [rows.slice(0, COLLAPSED_TAGS), rest, more];
}

// Ошибка самой issue уже на экране — вторую строку про теги не показываем.
function tagDistView() {
  if (dist.key !== cardKey() || card.issueError) {
    return null;
  }
  if (dist.error) {
    const msg = h('p', { class: 'hint', role: 'status' }, t('card.tagDistFailed', { error: errText(dist.error) }));
    return section('tagdist', t('card.tagDist'), msg);
  }
  const tags = (dist.tags ?? []).filter((tg) => tg.top?.length > 0);
  return tags.length > 0 ? section('tagdist', t('card.tagDist'), body(tags), tags.length) : null;
}

export function renderTagDist() {
  const el = $('.tagdist-slot');
  if (el) {
    clear(el);
    el.append(...[tagDistView()].filter(Boolean));
  }
}

/** Слот секции в карточке: рисуется из состояния модуля, перерисовывается по приходу ответа. */
export function tagDistSlot() {
  const el = h('div', { class: 'tagdist-slot' });
  const view = tagDistView();
  if (view) {
    el.append(view);
  }
  return el;
}

/** Грузит распределение тегов текущей issue (вызов — при открытии и обновлении карточки). Устаревший ответ отбрасывается. */
export async function loadTagDist() {
  const key = cardKey();
  const seq = ++dist.seq;
  // Обновление той же issue оставляет старые данные на экране, пока идёт запрос; другая issue — чистый лист.
  if (dist.key !== key) {
    Object.assign(dist, { key, tags: null, error: null });
  }
  renderTagDist();
  try {
    const r = await request(REQ.issuesTags, { connectionId: card.connId, issueId: card.issueId }, TAGS_TIMEOUT_MS);
    if (seq === dist.seq) {
      Object.assign(dist, { tags: r.tags, error: null });
    }
  } catch (e) {
    if (seq === dist.seq) {
      Object.assign(dist, { tags: null, error: e });
    }
  }
  if (seq === dist.seq) {
    renderTagDist();
  }
}
