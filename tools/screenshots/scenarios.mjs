// The listing screenshots as data. A new picture = one more entry in SCENARIOS (and a line in the manifest's `screenshots`).
//
// mode 'harness': a page of ours draws the built panel page(s) inside Orca's embedded browser (orca tab …), with the Orca
//   theme variables set by us (so light works: `plugin shot --theme light` does not repaint html panels) and optional
//   click/wait steps (so the card, the connections screen and the Assign menu can be reached). One browser screenshot = the file.
//   frames: [{ surface: 'sidebar'|'tab', x, y, width, height, chrome, issue?, steps }]. `chrome` draws a rounded, shadowed window
//   around the frame (false = the frame is the whole canvas). `issue` (tab only) is the shortId written to the tab's marker file.
//   steps run in the frame, in order: { wait: css, text? } polls until an element appears, { click: css, text? } clicks it;
//   `text` keeps only elements whose text contains it. The first wait of every frame should name what proves the data has drawn.
// mode 'shot': `orca plugin shot` of the real plugin ('panel' sidebar or the 'editor' for the tab) in Orca's own theme.
//   { surface: 'panel'|'editor', issue?, width, height }. Orca applies `--theme` only while its window is hidden or minimized,
//   while a browser tab (harness) needs the window visible — so no scenario below uses it; run such an entry alone (--only).
import { ISSUES } from './demo-data.mjs';
import { LIMITS } from './limits.mjs';

export const CANVAS = { width: 1600, height: 1000 };

// Orca's palette is only three variables (pitfalls: theme); `canvas` and `shadow` colour the backdrop of the compositions.
export const THEMES = {
  dark: {
    background: '#1b1f30',
    foreground: '#e4e6ee',
    destructive: '#e5484d',
    canvas: 'linear-gradient(135deg, #10121c, #1d2140)',
    shadow: 'rgba(0, 0, 0, 0.5)',
  },
  light: {
    background: '#ffffff',
    foreground: '#1d2130',
    destructive: '#e5484d',
    canvas: 'linear-gradient(135deg, #f1f3fb, #e2e7f6)',
    shadow: 'rgba(40, 50, 90, 0.25)',
  },
};

export const MODES = ['harness', 'shot'];
export const SURFACES = { harness: ['sidebar', 'tab'], shot: ['panel', 'editor'] };

const FEATURED = 'WEB-STORE-4F';
const LIST_READY = { wait: '.issue' };

const sidebarFrame = (x, steps) => ({ surface: 'sidebar', x, y: 70, width: 420, height: 860, chrome: true, steps });
const fullTab = (steps) => ({ surface: 'tab', x: 0, y: 0, ...CANVAS, chrome: false, issue: FEATURED, steps });

const openCard = [LIST_READY, { click: '.issue', text: FEATURED }, { wait: '.frame-head' }];
const openConnections = [
  { wait: 'button[title="Connections"]' },
  { click: 'button[title="Connections"]' },
  { wait: '.conn-list' },
];

export const SCENARIOS = [
  {
    name: 'sidebar-dark',
    out: 'sidebar-dark.png',
    mode: 'harness',
    theme: 'dark',
    frames: [sidebarFrame(135, [LIST_READY]), sidebarFrame(590, openCard), sidebarFrame(1045, openConnections)],
  },
  {
    name: 'sidebar-light',
    out: 'sidebar-light.png',
    mode: 'harness',
    theme: 'light',
    // The third frame ends on the "New connection" form: it shows the scopes table the plugin explains.
    frames: [
      sidebarFrame(135, [LIST_READY]),
      sidebarFrame(590, openCard),
      sidebarFrame(1045, [...openConnections, { click: '.section-head .btn', text: 'Add' }, { wait: '.dialog' }]),
    ],
  },
  {
    name: 'tab-dark',
    out: 'tab-dark.png',
    mode: 'harness',
    theme: 'dark',
    frames: [fullTab([LIST_READY, { wait: '.frame-head' }])],
  },
  {
    name: 'tab-light',
    out: 'tab-light.png',
    mode: 'harness',
    theme: 'light',
    frames: [fullTab([LIST_READY, { wait: '.frame-head' }])],
  },
  {
    name: 'assign-light',
    out: 'assign-light.png',
    mode: 'harness',
    theme: 'light',
    frames: [fullTab([LIST_READY, { wait: '.frame-head' }, { click: 'button', text: 'Assign' }, { wait: '.menu' }])],
  },
];

const known = new Set(ISSUES.map((i) => i.short));
const isCss = (v) => typeof v === 'string' && v.length > 0;

/** Problems with a scenario list (empty = valid). Pure: checked by tests and by `--check` without Orca. */
export function validateScenarios(list = SCENARIOS) {
  const problems = [];
  const names = new Set();
  const outs = new Set();
  if (list.length === 0) {
    problems.push('the scenario list is empty');
  }
  if (list.length > LIMITS.maxFiles) {
    problems.push(`${list.length} scenarios, but the listing allows at most ${LIMITS.maxFiles} screenshots`);
  }
  for (const s of list) {
    const at = `scenario "${s.name}"`;
    if (!/^[a-z0-9-]+$/.test(s.name ?? '')) {
      problems.push(`${at}: name must be lowercase letters, digits and dashes`);
    }
    if (names.has(s.name)) {
      problems.push(`${at}: duplicate name`);
    }
    names.add(s.name);
    if (!/^[a-z0-9-]+\.png$/.test(s.out ?? '')) {
      problems.push(`${at}: out must be a plain *.png file name`);
    }
    if (outs.has(s.out)) {
      problems.push(`${at}: duplicate output ${s.out}`);
    }
    outs.add(s.out);
    if (!THEMES[s.theme]) {
      problems.push(`${at}: theme must be one of ${Object.keys(THEMES).join(', ')}`);
    }
    if (!MODES.includes(s.mode)) {
      problems.push(`${at}: mode must be one of ${MODES.join(', ')}`);
      continue;
    }
    if (s.mode === 'shot') {
      if (!SURFACES.shot.includes(s.surface)) {
        problems.push(`${at}: surface must be one of ${SURFACES.shot.join(', ')}`);
      }
      if (s.surface === 'editor' && !known.has(s.issue)) {
        problems.push(`${at}: unknown issue ${s.issue}`);
      }
      if (!(s.width >= LIMITS.minWidth && s.height >= LIMITS.minHeight)) {
        problems.push(`${at}: size ${s.width}×${s.height} is below ${LIMITS.minWidth}×${LIMITS.minHeight}`);
      }
      continue;
    }
    if (!Array.isArray(s.frames) || s.frames.length === 0) {
      problems.push(`${at}: needs frames`);
      continue;
    }
    for (const [i, f] of s.frames.entries()) {
      const fat = `${at}, frame ${i}`;
      if (!SURFACES.harness.includes(f.surface)) {
        problems.push(`${fat}: surface must be one of ${SURFACES.harness.join(', ')}`);
      }
      if (f.surface === 'tab' && !known.has(f.issue)) {
        problems.push(`${fat}: unknown issue ${f.issue}`);
      }
      if (
        !(
          f.x >= 0 &&
          f.y >= 0 &&
          f.width > 0 &&
          f.height > 0 &&
          f.x + f.width <= CANVAS.width &&
          f.y + f.height <= CANVAS.height
        )
      ) {
        problems.push(`${fat}: the frame does not fit the ${CANVAS.width}×${CANVAS.height} canvas`);
      }
      for (const step of f.steps ?? []) {
        const verb = 'click' in step ? 'click' : 'wait' in step ? 'wait' : null;
        if (!verb || !isCss(step[verb])) {
          problems.push(`${fat}: a step must be { wait: css } or { click: css }`);
        }
      }
      if (!(f.steps ?? []).some((step) => 'wait' in step)) {
        problems.push(`${fat}: needs at least one wait step, otherwise nothing proves the data has drawn`);
      }
    }
  }
  return problems;
}
