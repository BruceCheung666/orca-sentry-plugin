import { h } from './dom.js';

export function syncTheme() {
  const probe = h('div', {
    style: { position: 'absolute', visibility: 'hidden', background: 'var(--orca-background, var(--bg))' },
  });
  document.body.append(probe);
  const m = getComputedStyle(probe).backgroundColor.match(/[\d.]+/g);
  probe.remove();
  if (!m || (m.length > 3 && +m[3] === 0)) {
    return;
  }
  const lin = (channel) => {
    const v = channel / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin(+m[0]) + 0.7152 * lin(+m[1]) + 0.0722 * lin(+m[2]);
  document.documentElement.classList.toggle('light', lum > 0.4);
}
