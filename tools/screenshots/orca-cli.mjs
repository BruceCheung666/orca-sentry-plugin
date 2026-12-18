// Thin wrappers over the `orca` CLI (always with --json). Everything that talks to a live Orca lives here, so the rest
// of the screenshot code stays testable without one.
import { execFile } from 'node:child_process';

export class OrcaError extends Error {}

/** Runs `orca <args> --json` and returns its `result`. Throws OrcaError with the CLI's own message on failure. */
export function orca(args, { timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('orca', [...args, '--json'], { maxBuffer: 64 << 20, timeout: timeoutMs }, (err, stdout, stderr) => {
      let parsed = null;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        // not JSON: reported below through stderr or the exit error
      }
      if (err || parsed?.ok === false) {
        const detail = parsed?.error?.message || String(stderr || '').trim() || err?.message || 'unknown error';
        reject(new OrcaError(`orca ${args.slice(0, 3).join(' ')}: ${detail}`));
        return;
      }
      resolve(parsed?.result ?? parsed);
    });
  });
}

/** First value anywhere in `tree` for which `pick(key, value)` is truthy (the CLI's JSON shapes vary between versions). */
export function findDeep(tree, pick) {
  if (tree && typeof tree === 'object') {
    for (const [key, value] of Object.entries(tree)) {
      if (pick(key, value)) {
        return value;
      }
      const inner = findDeep(value, pick);
      if (inner !== undefined) {
        return inner;
      }
    }
  }
  return undefined;
}

/** The development plugin entry for `key` from `orca plugin list`, or null when it is not loaded. */
export async function findDevPlugin(key) {
  const { plugins = [] } = await orca(['plugin', 'list']);
  // An unloaded dev folder can linger in the list as `disabled`: that is not a plugin a request can reach.
  return plugins.find((p) => p.pluginKey === key && p.isDev && !['disabled', 'invalid'].includes(p.status)) ?? null;
}

/** plugin.request equivalent: calls a worker handler of the dev plugin loaded from `root`. */
export async function devRequest(root, name, input = {}) {
  const res = await orca(['plugin', 'dev', 'request', root, name, '--data', JSON.stringify(input)], {
    timeoutMs: 120_000,
  });
  // `--json` prints { pluginKey, name, result }; the handler's own answer is `result`.
  return res && typeof res === 'object' && 'pluginKey' in res ? res.result : res;
}

/** `orca plugin shot` → the CLI's report { path, width, height, theme, themeApplied, themeReason, settled, errors }. */
export function pluginShot(key, target, { theme, width, height, out }) {
  const size = [...(width ? ['--width', String(width)] : []), ...(height ? ['--height', String(height)] : [])];
  return orca(['plugin', 'shot', key, ...target, '--theme', theme, ...size, '--out', out], { timeoutMs: 90_000 });
}

/** Embedded-browser session for one scene: open → run → screenshot → close. */
export async function openPage(url) {
  const res = await orca(['tab', 'create', '--url', url, '--focus']);
  const id = findDeep(res, (key, value) => key === 'browserPageId' && typeof value === 'string');
  if (!id) {
    throw new OrcaError(`orca tab create: no browserPageId in ${JSON.stringify(res).slice(0, 300)}`);
  }
  return id;
}

// The emulation outlives the tab's content, so every setViewport is paired with a reset.
export const setViewport = (page, width, height, scale = 1) =>
  orca(['viewport', '--page', page, '--width', String(width), '--height', String(height), '--scale', String(scale)]);

export const resetViewport = (page) => orca(['viewport', '--page', page, '--reset']);

/** The page's own view of its size: { width, height, dpr } (innerWidth × innerHeight in CSS pixels). */
export async function pageSize(page) {
  const res = await evaluate(page, 'innerWidth + "x" + innerHeight + "@" + devicePixelRatio');
  const m = /(\d+)x(\d+)@([\d.]+)/.exec(
    String(findDeep(res, (_k, v) => typeof v === 'string' && /x.*@/.test(v)) ?? ''),
  );
  if (!m) {
    throw new OrcaError(`cannot read the page size from ${JSON.stringify(res).slice(0, 200)}`);
  }
  return { width: Number(m[1]), height: Number(m[2]), dpr: Number(m[3]) };
}

export const waitFor = (page, expression, timeoutMs) =>
  orca(['wait', '--page', page, '--fn', expression, '--timeout', String(timeoutMs)], { timeoutMs: timeoutMs + 30_000 });

export const evaluate = (page, expression) => orca(['eval', '--page', page, '--expression', expression]);

/** Screenshot of the page's viewport → path of the PNG the CLI wrote. */
export async function screenshotPage(page) {
  const res = await orca(['screenshot', '--page', page, '--format', 'png']);
  const path = findDeep(res, (_key, value) => typeof value === 'string' && value.endsWith('.png'));
  if (!path) {
    throw new OrcaError(`orca screenshot: no PNG path in ${JSON.stringify(res).slice(0, 300)}`);
  }
  return path;
}

export const closePage = (page) => orca(['tab', 'close', '--page', page]);
