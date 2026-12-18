// Regenerates the listing screenshots (assets/screenshots/*.png) from a fake Sentry — see tools/screenshots/ and
// .claude/docs/process/release-checklist.md. Plain Node, no dependencies.
//
//   node tools/screenshots.mjs --check            validate scenarios and the existing files against the catalog limits (no Orca)
//   node tools/screenshots.mjs [--out-dir <dir>]  shoot every scenario into <dir> (default assets/screenshots)
//   options: --only a,b  --allow-foreign-connections  --fake-port <n>
//
// A live run needs the plugin loaded as a dev plugin and Orca's window hidden/minimized or at least not covering the shots;
// it never loads or unloads the plugin itself (that takes the shared dev slot and the owner's approval).
import { access, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkExisting } from './screenshots/check.mjs';
import { startDemoSentry } from './screenshots/fake-sentry.mjs';
import { startHarness } from './screenshots/harness.mjs';
import { checkImages, kb, readPngSize } from './screenshots/limits.mjs';
import * as cli from './screenshots/orca-cli.mjs';
import { cropTopLeft } from './screenshots/png.mjs';
import { CANVAS, SCENARIOS, validateScenarios } from './screenshots/scenarios.mjs';

const USAGE = `node tools/screenshots.mjs --check            validate scenarios and existing files against the catalog limits (no Orca)
node tools/screenshots.mjs --out-dir .tmp/shots   shoot every scenario into a scratch folder (relative to the repository root)
node tools/screenshots.mjs --overwrite            shoot into assets/screenshots/, replacing the files there
options: --only a,b  --allow-foreign-connections  --fake-port <0..65535>`;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCENE_TIMEOUT_MS = 90_000;
// Connections this script creates; cleanup deletes only ids that appeared during the run AND carry one of these names.
const OUR_CONNECTION_NAMES = ['Acme (full access)', 'Acme (read-only)'];

export function parseArgs(argv) {
  const opts = {
    check: false,
    outDir: null,
    only: null,
    allowForeign: false,
    overwrite: false,
    fakePort: 0,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`${arg} needs a value`);
      }
      return argv[++i];
    };
    if (arg === '--check' || arg === '--dry-run') {
      opts.check = true;
    } else if (arg === '--out-dir') {
      opts.outDir = value();
    } else if (arg === '--only') {
      opts.only = value().split(',').filter(Boolean);
    } else if (arg === '--allow-foreign-connections') {
      opts.allowForeign = true;
    } else if (arg === '--overwrite') {
      opts.overwrite = true;
    } else if (arg === '--fake-port') {
      const port = value();
      if (!/^\d+$/.test(port) || Number(port) > 65535) {
        throw new Error('--fake-port must be an integer from 0 to 65535');
      }
      opts.fakePort = Number(port);
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  return opts;
}

const say = (line = '') => console.log(line);

function printTable(rows) {
  for (const r of rows) {
    say(`  ${r.name.padEnd(22)} ${`${r.width}×${r.height}`.padEnd(10)} ${String(kb(r.size)).padStart(5)} KB`);
  }
}

function prerequisites(key) {
  return [
    `The dev plugin ${key} is not loaded in Orca. This script never loads it itself (it takes the shared dev slot and`,
    "the owner's --approve fingerprint). Do this first, from this folder:",
    '  1. node tools/build.mjs                      # the panel pages are not in git',
    '  2. orca plugin dev load . --approve <fp>     # the first run without --approve prints the fingerprint',
    '  3. node tools/screenshots.mjs',
    `Afterwards free the slot: orca plugin dev unload ${key}`,
  ].join('\n');
}

async function runCheck(opts) {
  const problems = validateScenarios();
  say(`scenarios: ${SCENARIOS.map((s) => `${s.name} (${s.mode}, ${s.theme})`).join(', ')}`);
  const outDir = resolve(ROOT, opts.outDir ?? 'assets/screenshots');
  const existing = await checkExisting({ root: ROOT, outDir, scenarios: SCENARIOS });
  say(`files in ${outDir}:`);
  printTable(existing.rows);
  for (const note of existing.notes) {
    say(`note: ${note}`);
  }
  const all = [...problems, ...existing.problems];
  for (const p of all) {
    say(`PROBLEM: ${p}`);
  }
  say(all.length === 0 ? 'ok' : `${all.length} problem(s)`);
  return all.length === 0 ? 0 : 1;
}

/** Refuses to replace existing screenshots unless `overwrite`; checked before anything is started. */
export async function assertNoOverwrite(outDir, scenarios, overwrite) {
  if (overwrite) {
    return;
  }
  const existing = [];
  for (const s of scenarios) {
    if (
      await access(join(outDir, s.out)).then(
        () => true,
        () => false,
      )
    ) {
      existing.push(s.out);
    }
  }
  if (existing.length > 0) {
    throw new Error(
      `${existing.join(', ')} already exist in ${outDir} and would be replaced. For a trial run use --out-dir .tmp/shots; ` +
        'to replace them on purpose (before a release) pass --overwrite.',
    );
  }
}

async function runLive(opts) {
  const invalid = validateScenarios();
  if (invalid.length > 0) {
    throw new Error(`The scenario list is invalid:\n${invalid.join('\n')}`);
  }
  const manifest = JSON.parse(await readFile(join(ROOT, 'orca-plugin.json'), 'utf8'));
  const key = `local.${manifest.id}`;
  const panelId = manifest.contributes.panels[0].id;
  const outDir = resolve(ROOT, opts.outDir ?? 'assets/screenshots');
  const stage = join(ROOT, '.tmp', 'screenshots-run');
  const scenarios = opts.only ? SCENARIOS.filter((s) => opts.only.includes(s.name)) : SCENARIOS;
  if (opts.only && scenarios.length !== opts.only.length) {
    throw new Error(`--only names an unknown scenario; known: ${SCENARIOS.map((s) => s.name).join(', ')}`);
  }

  await assertNoOverwrite(outDir, scenarios, opts.overwrite);
  for (const page of ['panel/sidebar.html', 'panel/tab-built.html']) {
    await readFile(join(ROOT, page)).catch(() => {
      throw new Error(`${page} is missing — run node tools/build.mjs first`);
    });
  }
  if (!(await cli.findDevPlugin(key))) {
    throw new Error(prerequisites(key));
  }
  const request = (name, input) => cli.devRequest(ROOT, name, input);
  const before = await request('connections.list', {}).catch((e) => {
    throw new Error(`${e.message}\nThe dev plugin ${key} must be loaded from THIS folder (orca plugin dev load .).`);
  });
  if (before.connections.length > 0 && !opts.allowForeign) {
    throw new Error(
      `The dev plugin already has ${before.connections.length} connection(s) (the dev load shares the owner's ${key} storage). ` +
        'The connections screen would show them in a screenshot. Remove them, or pass --allow-foreign-connections ' +
        'if no scenario shows the connections list.',
    );
  }

  await rm(stage, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  const fake = await startDemoSentry({ port: opts.fakePort });
  const knownIds = new Set(before.connections.map((c) => c.id));
  const saves = new Set(); // connections.save calls in flight: cleanup waits for them, so a late save cannot slip past it
  const pages = [];
  let harness = null;
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    for (const page of pages) {
      await cli.closePage(page).catch((e) => say(`warning: could not close browser tab ${page}: ${e.message}`));
    }
    await Promise.allSettled([...saves]);
    // Not a list of ids we remember but a diff against the start: it also catches a save whose answer never arrived.
    const now = await request('connections.list', {}).catch(() => ({ connections: [] }));
    for (const c of now.connections) {
      if (!knownIds.has(c.id) && OUR_CONNECTION_NAMES.includes(c.name)) {
        await request('connections.delete', { id: c.id }).catch((e) =>
          say(`warning: could not delete connection ${c.id}: ${e.message}`),
        );
      }
    }
    if (before.activeId) {
      await request('connections.setActive', { id: before.activeId }).catch(() => {});
    }
    await harness?.close();
    await fake.close();
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, () => cleanup().finally(() => process.exit(130)));
  }
  const saveConnection = (name, token) => {
    const call = request('connections.save', { name, url: fake.url, org: fake.org, token });
    saves.add(call);
    return call.finally(() => saves.delete(call));
  };

  const results = [];
  try {
    // Explicit ids everywhere: the owner's active connection is never used (it is restored at the end anyway).
    const full = await saveConnection(OUR_CONNECTION_NAMES[0], fake.tokens.full.value);
    const limited = await saveConnection(OUR_CONNECTION_NAMES[1], fake.tokens.limited.value);
    for (const { id } of [full, limited]) {
      await request('connections.test', { id }); // stores the granted scopes: the read-only one gets its "missing" badge
    }
    await request('connections.setActive', { id: full.id });

    harness = await startHarness({
      root: ROOT,
      rpc: request,
      markerOf: (frame) => ({ connectionId: full.id, issueId: fake.issueId(frame.issue) }),
      scenarios,
    });

    for (const s of scenarios) {
      const file = join(stage, s.out);
      process.stdout.write(`${s.name} (${s.mode}, ${s.theme}) … `);
      try {
        if (s.mode === 'harness') {
          await shootHarness(harness.sceneUrl(s.name), file, pages);
        } else {
          await shootReal(s, { key, panelId, connectionId: full.id, issueId: fake.issueId(s.issue), file, stage });
        }
        results.push({ s, file });
        say('done');
      } catch (e) {
        results.push({ s, error: e.message });
        say(`FAILED\n    ${e.message}`);
      }
    }
  } finally {
    await cleanup();
  }

  const done = results.filter((r) => r.file);
  const { problems, rows } = checkImages(
    await Promise.all(done.map(async (r) => ({ name: r.s.out, bytes: await readFile(r.file) }))),
  );
  say('\nresult:');
  printTable(rows);
  const failed = results.filter((r) => r.error);
  if (failed.length === 0 && problems.length === 0) {
    await mkdir(outDir, { recursive: true });
    for (const r of done) {
      await copyFile(r.file, join(outDir, r.s.out));
    }
    say(
      `\n${done.length} screenshot(s) written to ${outDir}. Look at every one before committing (fictional data only).`,
    );
    return 0;
  }
  for (const p of problems) {
    say(`PROBLEM: ${p}`);
  }
  say(
    `\n${failed.length} scenario(s) failed, ${problems.length} limit problem(s). Nothing was copied to ${outDir}; the shots are in ${stage}.`,
  );
  return 1;
}

// The embedded browser has its own page zoom (0.9 on the author's machine): `viewport 1600×1000` is 1600×1000 device pixels,
// but the page then runs at devicePixelRatio 0.9 and the scene (1600 CSS px) would cover only 1440 of them. Counter it by
// zooming the scene by 1/dpr, so one scene pixel is exactly one device pixel; the screenshot is a bit larger than the
// viewport (it is the pane), and the scene sits in its top-left corner, where shootHarness crops it.
async function fitViewport(page) {
  await cli.setViewport(page, CANVAS.width, CANVAS.height);
  const { dpr } = await cli.pageSize(page);
  if (Math.abs(dpr - 1) > 0.01) {
    await cli.evaluate(page, `document.body.style.zoom = ${(1 / dpr).toFixed(5)}`);
  }
  const covered = await cli.evaluate(
    page,
    'Math.round(document.body.getBoundingClientRect().width * devicePixelRatio)',
  );
  const got = Number(cli.findDeep(covered, (_key, value) => typeof value === 'number' || /^\d+$/.test(String(value))));
  if (!(Math.abs(got - CANVAS.width) <= 1)) {
    throw new Error(`the scene covers ${got} device pixels instead of ${CANVAS.width} (page ratio ${dpr})`);
  }
}

// One scene in Orca's embedded browser: open, size the viewport, wait for the scene's steps, shoot, close.
async function shootHarness(url, file, pages) {
  const page = await cli.openPage(url);
  pages.push(page);
  try {
    await fitViewport(page);
    try {
      await cli.waitFor(page, 'window.__sceneDone === true', SCENE_TIMEOUT_MS);
    } catch (e) {
      const why = await cli.evaluate(page, 'window.__sceneError || "scene did not finish"').catch(() => null);
      throw new Error(`${e.message}${why ? `\n    scene says: ${JSON.stringify(why).slice(0, 300)}` : ''}`);
    }
    await copyFile(await cli.screenshotPage(page), file);
  } finally {
    await cli.resetViewport(page).catch(() => {});
    await cli.closePage(page).catch(() => {});
    const at = pages.indexOf(page);
    if (at >= 0) {
      pages.splice(at, 1);
    }
  }
  // The shot is the whole pane, not the emulated viewport: the scene sits in its top-left corner and the rest is cut off.
  const shot = await readFile(file);
  const { width, height } = readPngSize(shot);
  if (width < CANVAS.width || height < CANVAS.height) {
    throw new Error(
      `the browser tab is ${width}×${height}, the scene needs ${CANVAS.width}×${CANVAS.height}: make the Orca window larger`,
    );
  }
  if (width !== CANVAS.width || height !== CANVAS.height) {
    await writeFile(file, cropTopLeft(shot, CANVAS.width, CANVAS.height));
  }
}

// `orca plugin shot` of the real plugin: the theme is Orca's own, applied only while the window is hidden or minimized.
async function shootReal(s, { key, panelId, connectionId, issueId, file, stage }) {
  let target = ['--panel', panelId];
  if (s.surface === 'editor') {
    const marker = join(stage, 'Sentry.sentry');
    await writeFile(marker, `${JSON.stringify({ connectionId, issueId })}\n`);
    target = ['--editor', marker];
  }
  const res = await cli.pluginShot(key, target, { theme: s.theme, width: s.width, height: s.height, out: file });
  if (res.themeApplied === false) {
    throw new Error(
      `the ${s.theme} theme was not applied (${res.themeReason ?? 'unknown reason'}): hide or minimize Orca's window`,
    );
  }
  if (res.settled === false || (res.errors?.length ?? 0) > 0) {
    throw new Error(`the panel did not settle cleanly: ${JSON.stringify(res.errors ?? []).slice(0, 300)}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      say(USAGE);
    } else {
      process.exitCode = await (opts.check ? runCheck(opts) : runLive(opts));
    }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
  }
}
