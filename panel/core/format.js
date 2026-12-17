import { t, fmtDate, fmtRelative, fmtNumber } from '../i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Время и числа — Intl.* из i18n.js (fmtRelative/fmtDate/fmtNumber) с языком Orca.
export const relTime = (iso) => fmtRelative(iso);

export const absTime = (iso) => fmtDate(iso);

export const fmtCount = (n) => {
  const v = Number(n) || 0;
  return v < 1000 ? fmtNumber(v) : fmtNumber(v, { notation: 'compact', maximumFractionDigits: 1 });
};

/** Sparkline из stats [[ts, n]…]: SVG через createElementNS, в атрибуты попадают только числа. */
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
