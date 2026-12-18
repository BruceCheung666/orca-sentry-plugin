import { h } from './dom.js';
import { hasOrca } from './transport.js';

// Light/dark theme is the html.light class (palette in styles/theme.css); detected from the --orca-background brightness.
function syncTheme() {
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

/** Single theme entry point: initial sync and all subscriptions to its change (Orca changes the html style/class and <head>). */
export function initTheme() {
  syncTheme();
  new MutationObserver(syncTheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style', 'class', 'data-theme'],
  });
  new MutationObserver(syncTheme).observe(document.head, { childList: true, subtree: true, characterData: true });
  window.matchMedia?.('(prefers-color-scheme: light)').addEventListener?.('change', syncTheme);
  if (hasOrca) {
    window.orca.on?.('theme', syncTheme);
  }
}
