// The harness for `mode: 'harness'` scenarios: a local web server (127.0.0.1) that serves
//   /scene/<name>        the composition page: a canvas with one iframe per frame, plus a script running the frames' steps,
//   /frame/<surface>     a built panel page (sidebar / tab) with a stub `window.orca` and the theme variables,
//   POST /rpc/<token>    plugin.request from the stub, forwarded to `rpc(name, input)` (the real worker, via `dev request`).
//                        Only the read handlers in RPC_ALLOWED, and only on the random path of this run.
// The scene sets window.__sceneDone (or __sceneError) when every frame's steps have finished; the entry script waits on that.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { CANVAS, THEMES } from './scenarios.mjs';

const PAGES = { sidebar: 'panel/sidebar.html', tab: 'panel/tab-built.html' };
// What the scenarios' panels need to draw: reads only. Never connections.save/delete/setActive/test, issues.update, skips/links
// writes, tab.open, frame.open or notify.check — a page reaching this server must not be able to change anything.
// Also out: fix.defaults/fix.start (workspace), merge.check/resolve/dismiss, autoclose.set, and merge.pending — it prunes
// orphaned proposals in storage; the merge bar treats its refusal as "no proposals", which is what the shots show anyway.
export const RPC_ALLOWED = new Set([
  'ping',
  'answer.part',
  'connections.list',
  'issues.list',
  'issues.get',
  'issues.event',
  'issues.tags',
  'issues.stats',
  'projects.list',
  'environments.list',
  'members.list',
  'teams.list',
  'users.me',
  'skips.list',
  'links.list',
  'repos.resolve',
  'notify.locale',
  'fix.check',
  'mcp.status',
  'autoclose.get',
]);
const STEP_TIMEOUT_MS = 25_000;
const SETTLE_MS = 1500; // charts and sparklines animate in after the data arrives

// <, >, & and the line separators escaped, so JSON inside an inline <script> can never close it.
const UNSAFE_IN_SCRIPT = /[<>&\u2028\u2029]/g;
const jsonForScript = (value) =>
  JSON.stringify(value).replace(UNSAFE_IN_SCRIPT, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** The `window.orca` stand-in injected into a frame page. `marker` (tab only) is what the custom editor's document holds. */
export function stubScript({ theme, marker, rpcPath = '/rpc' }) {
  const t = THEMES[theme];
  const document = marker
    ? `document: { get: async () => ({ content: { kind: 'text', text: ${jsonForScript(JSON.stringify(marker))} } }), onDidChange() {} },`
    : '';
  return `<style>html{--orca-background:${t.background};--orca-foreground:${t.foreground};--orca-destructive:${t.destructive};color-scheme:${theme};font-family:-apple-system,system-ui,sans-serif;scrollbar-width:none}
/* No animations: a shot taken mid-way through a dialog's pop-in would show it half transparent. */
*,*::before,*::after{animation:none!important;transition:none!important}</style>
<script>
window.orca = {
  locale: 'en',
  on() {},
  host: { call: async (method) => (method === 'workspace.readContext' ? { workspaceId: 'demo' } : { opened: false }) },
  plugin: {
    on() {},
    async request(name, input) {
      const res = await fetch(${jsonForScript(rpcPath)}, { method: 'POST', body: JSON.stringify({ name, input }) });
      const body = await res.json();
      if (!res.ok) {
        const error = new Error(body.message || 'request failed');
        error.code = body.code;
        throw error;
      }
      return body;
    },
  },
  ${document}
};
</script>`;
}

/** The composition page of a harness scenario. */
export function sceneHtml(scenario) {
  const theme = THEMES[scenario.theme];
  const windows = scenario.frames
    .map((f, i) => {
      const query = new URLSearchParams({ scene: scenario.name, frame: String(i) });
      const style = `left:${f.x}px;top:${f.y}px;width:${f.width}px;height:${f.height}px`;
      return `<div class="win${f.chrome ? ' chrome' : ''}" style="${style}"><iframe src="/frame/${f.surface}?${query}"></iframe></div>`;
    })
    .join('\n');
  return `<!doctype html>
<meta charset="utf-8">
<title>${scenario.name}</title>
<style>
  html, body { margin: 0; }
  body { position: relative; width: ${CANVAS.width}px; height: ${CANVAS.height}px; overflow: hidden; background: ${theme.canvas}; }
  .win { position: absolute; overflow: hidden; background: ${theme.background}; }
  .win.chrome { border-radius: 12px; box-shadow: 0 12px 40px ${theme.shadow}; outline: 1px solid rgba(128, 128, 160, 0.25); }
  iframe { display: block; width: 100%; height: 100%; border: 0; }
</style>
${windows}
<script>
const STEPS = ${jsonForScript(scenario.frames.map((f) => f.steps))};
const frames = [...document.querySelectorAll('iframe')];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const find = (i, css, text) =>
  [...(frames[i].contentDocument?.querySelectorAll(css) ?? [])].find((el) => !text || el.textContent.includes(text));

async function runFrame(i, steps) {
  for (const step of steps) {
    const css = step.wait ?? step.click;
    const deadline = Date.now() + ${STEP_TIMEOUT_MS};
    let el;
    while (!(el = find(i, css, step.text))) {
      if (Date.now() > deadline) {
        throw new Error('frame ' + i + ': no element ' + css + (step.text ? ' with text "' + step.text + '"' : ''));
      }
      await sleep(100);
    }
    if ('click' in step) {
      el.click();
      await sleep(200);
    }
  }
}

Promise.all(STEPS.map((steps, i) => runFrame(i, steps)))
  .then(() => sleep(${SETTLE_MS}))
  .then(() => { window.__sceneDone = true; }, (e) => { window.__sceneError = String(e.message); });
</script>`;
}

/**
 * Starts the harness. root: the plugin folder (built pages inside). rpc(name, input) → result, or throws an error with
 * `message` and `code`. markerOf(frame) → the tab's marker object. scenarios: what /scene/<name> pages are made from.
 * → { url, rpcPath, sceneUrl(name), close() }.
 */
export async function startHarness({ root, rpc, markerOf, scenarios, port = 0 }) {
  const byName = new Map(scenarios.map((s) => [s.name, s]));
  const rpcPath = `/rpc/${randomUUID()}`;
  const send = (res, status, type, body) => {
    res.writeHead(status, { 'Content-Type': type });
    res.end(body);
  };
  const server = createServer(async (req, res) => {
    // A DNS-rebinding page must not reach the worker through this server.
    if (req.headers.host !== `127.0.0.1:${server.address().port}`) {
      return send(res, 403, 'text/plain', 'forbidden');
    }
    const u = new URL(req.url, 'http://x');
    try {
      if (req.method === 'POST' && u.pathname === rpcPath) {
        let data = '';
        for await (const chunk of req) {
          data += chunk;
        }
        const { name, input } = JSON.parse(data);
        if (!RPC_ALLOWED.has(name)) {
          return send(
            res,
            403,
            'application/json',
            JSON.stringify({ message: `${name} is not allowed here`, code: 'forbidden' }),
          );
        }
        try {
          return send(res, 200, 'application/json', JSON.stringify((await rpc(name, input ?? {})) ?? null));
        } catch (e) {
          return send(
            res,
            500,
            'application/json',
            JSON.stringify({ message: String(e?.message ?? e).slice(0, 500), code: e?.code }),
          );
        }
      }
      const scene = u.pathname.startsWith('/scene/') ? byName.get(u.pathname.slice(7)) : null;
      if (scene?.mode === 'harness') {
        return send(res, 200, 'text/html; charset=utf-8', sceneHtml(scene));
      }
      const surface = u.pathname.startsWith('/frame/') ? u.pathname.slice(7) : null;
      const owner = byName.get(u.searchParams.get('scene'));
      const frame = owner?.frames?.[Number(u.searchParams.get('frame'))];
      if (PAGES[surface] && frame) {
        const marker = surface === 'tab' ? markerOf(frame) : null;
        const page = await readFile(`${root}/${PAGES[surface]}`, 'utf8');
        const html = page.replace(/<head[^>]*>/i, (m) => `${m}${stubScript({ theme: owner.theme, marker, rpcPath })}`);
        return send(res, 200, 'text/html; charset=utf-8', html);
      }
      send(res, 404, 'text/plain', 'not found');
    } catch (e) {
      send(res, 500, 'text/plain', String(e?.message ?? e));
    }
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    rpcPath,
    sceneUrl: (name) => `${url}/scene/${name}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}
