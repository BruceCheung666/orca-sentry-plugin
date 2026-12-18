import { t, fmtDate, fmtRelative, fmtNumber } from '../i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Time and numbers: Intl.* from i18n.js (fmtRelative/fmtDate/fmtNumber) with the Orca language.
export const relTime = (iso) => fmtRelative(iso);

export const absTime = (iso) => fmtDate(iso);

export const fmtCount = (n) => {
  const v = Number(n) || 0;
  return v < 1000 ? fmtNumber(v) : fmtNumber(v, { notation: 'compact', maximumFractionDigits: 1 });
};

/** Sparkline from stats [[ts, n]…]: SVG via createElementNS, only numbers end up in attributes. */
export function sparkline(stats, w = 56, ht = 18) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries({ width: w, height: ht, viewBox: `0 0 ${w} ${ht}`, class: 'spark' })) {
    svg.setAttribute(k, v);
  }
  const values = (Array.isArray(stats) ? stats : []).map((p) => Math.max(0, Number(p?.[1]) || 0));
  const base = document.createElementNS(SVG_NS, 'path');
  base.setAttribute('class', 'spark-base');
  base.setAttribute('d', `M0 ${ht - 0.5}H${w}`);
  svg.append(base);
  if (values.length > 0) {
    const max = Math.max(1, ...values);
    const bw = w / values.length;
    let d = '';
    values.forEach((v, i) => {
      if (v > 0) {
        const bh = Math.max(1.5, (v / max) * ht);
        d += `M${(i * bw).toFixed(2)} ${ht}V${(ht - bh).toFixed(2)}h${Math.max(bw - 1, 0.8).toFixed(2)}V${ht}z`;
      }
    });
    const bars = document.createElementNS(SVG_NS, 'path');
    bars.setAttribute('d', d);
    bars.setAttribute('fill', 'currentColor');
    svg.append(bars);
  }
  const title = document.createElementNS(SVG_NS, 'title');
  title.textContent = t('issues.eventsIn24h', { count: values.reduce((a, b) => a + b, 0) });
  svg.append(title);
  return svg;
}

/** String after trim() starts with `{`/`[` and passes JSON.parse -> the value, otherwise null (scalars are not expanded). */
export function parseJsonContainer(text) {
  if (typeof text !== 'string') {
    return null;
  }
  const s = text.trim();
  if (s[0] !== '{' && s[0] !== '[') {
    return null;
  }
  try {
    const v = JSON.parse(s);
    return v !== null && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

// The Sentry JS SDK writes String(arg) into the console-breadcrumb message and the object itself into data.arguments.
const OBJECT_PLACEHOLDER = '[object Object]';

/**
 * What to show in a breadcrumb row: summary is the collapsed text, source is where it came from (message | arguments | data),
 * messageJson is the JSON parsed from message, data is the "Data" block (null if equal to messageJson), dataCut means data was truncated.
 */
export function crumbParts(b) {
  const data = b?.data !== null && typeof b?.data === 'object' ? b.data : null;
  const keys = data ? Object.keys(data) : [];
  const dataCut = keys.length === 1 && data.truncated === true;
  const dataVal = data && !dataCut && keys.length > 0 ? data : null;
  const message = typeof b?.message === 'string' ? b.message : '';
  const args = dataVal?.arguments;
  let summary = message;
  let source = 'message';
  if (message === OBJECT_PLACEHOLDER && args !== undefined) {
    summary = JSON.stringify(args);
    source = 'arguments';
  } else if (!message && dataVal) {
    summary = JSON.stringify(dataVal);
    source = 'data';
  }
  const parsed = parseJsonContainer(message);
  // Nothing to expand in `{}`/`[]`: the button would be useless.
  const messageJson = parsed !== null && Object.keys(parsed).length > 0 ? parsed : null;
  // The same JSON in message and data is shown once, in message.
  const dataDup = dataVal !== null && messageJson !== null && JSON.stringify(dataVal) === JSON.stringify(messageJson);
  return { summary, source, messageJson, data: dataDup ? null : dataVal, dataCut };
}
