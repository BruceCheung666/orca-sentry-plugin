import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { assertNoOverwrite, parseArgs } from '../tools/screenshots.mjs';
import { checkExisting } from '../tools/screenshots/check.mjs';
import { ENVIRONMENTS, ISSUES, ORG, PEOPLE, PROJECTS, TEAMS, TOKENS } from '../tools/screenshots/demo-data.mjs';
import { startDemoSentry } from '../tools/screenshots/fake-sentry.mjs';
import { RPC_ALLOWED, startHarness } from '../tools/screenshots/harness.mjs';
import { LIMITS, checkImages, readPngSize } from '../tools/screenshots/limits.mjs';
import { cropTopLeft } from '../tools/screenshots/png.mjs';
import { CANVAS, SCENARIOS, THEMES, validateScenarios } from '../tools/screenshots/scenarios.mjs';
import activate, { deactivate } from '../worker/main.mjs';
import { REQUESTS } from '../worker/protocol.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// A PNG signature + IHDR is all readPngSize looks at; `padTo` makes the buffer as large as the case needs.
function fakePng(width, height, padTo = 0) {
  const head = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.alloc(Math.max(0, padTo - head.length))]);
}

// ---- demo data ----

test('demo data: ids are unique and every reference points at something that exists', () => {
  const shorts = ISSUES.map((i) => i.short);
  assert.equal(new Set(shorts).size, shorts.length, 'short ids are unique');
  assert.equal(new Set(PROJECTS.map((p) => p.id)).size, PROJECTS.length);
  assert.equal(new Set(PEOPLE.map((p) => p.userId)).size, PEOPLE.length);
  for (const i of ISSUES) {
    assert.ok(
      PROJECTS.some((p) => p.slug === i.project),
      `${i.short}: project ${i.project}`,
    );
    assert.ok(i.short.startsWith(`${i.project.toUpperCase()}-`), `${i.short}: short id starts with the project`);
    assert.ok(['unresolved', 'resolved', 'ignored'].includes(i.status), `${i.short}: status`);
    assert.ok(
      i.frames.length > 0 && i.frames.every((f) => f.ctx.length === 5),
      `${i.short}: frames with 5 context lines`,
    );
    assert.ok(Object.keys(i.tags).length > 0, `${i.short}: tags`);
    if (i.assignee) {
      const [kind, index] = i.assignee.split(':');
      const pool = kind === 'user' ? PEOPLE : TEAMS;
      assert.ok(['user', 'team'].includes(kind) && pool[Number(index)], `${i.short}: assignee ${i.assignee}`);
    }
  }
});

test('demo data: the variety the screenshots need — levels, statuses, an unseen and a bookmarked issue', () => {
  assert.ok(new Set(ISSUES.map((i) => i.level)).size >= 3, 'several levels');
  assert.ok(
    ['unresolved', 'resolved', 'ignored'].every((s) => ISSUES.some((i) => i.status === s)),
    'all statuses',
  );
  assert.ok(ISSUES.some((i) => i.seen === false) && ISSUES.some((i) => i.bookmarked));
});

test('demo data is fictional: example.com addresses only, no machine paths, no real-looking tokens', async () => {
  for (const p of PEOPLE) {
    assert.match(p.email, /@example\.com$/);
  }
  assert.equal(ORG.slug, 'acme-demo');
  const folder = join(ROOT, 'tools', 'screenshots');
  const sources = [join(ROOT, 'tools', 'screenshots.mjs'), ...(await readdir(folder)).map((n) => join(folder, n))];
  for (const file of sources) {
    const text = await readFile(file, 'utf8');
    assert.ok(!/\/Users\/|\/home\/[a-z]|C:\\\\Users/.test(text), `${file}: absolute machine path`);
    assert.ok(!/sntry[usr]_[A-Za-z0-9]{20,}/.test(text), `${file}: token-like string`);
    for (const host of text.match(/https?:\/\/[a-z0-9.-]+/g) ?? []) {
      assert.ok(
        /^https?:\/\/(127\.0\.0\.1|localhost|([a-z0-9-]+\.)*example\.com|x)$/.test(host),
        `${file}: host ${host}`,
      );
    }
  }
});

// ---- the fake answers what the plugin asks, checked through the real worker ----

let fake;
before(async () => {
  fake = await startDemoSentry({ now: Date.parse('2026-12-18T12:00:00Z') });
});
after(() => fake.close());
afterEach(() => deactivate());

async function pluginAgainstFake(token = TOKENS.full.value) {
  const handlers = {};
  const store = new Map();
  const secrets = new Map();
  activate({
    panels: { handle: (name, fn) => (handlers[name] = fn), post() {} },
    commands: { register() {} },
    events: { on() {} },
    host: { has: () => true, call: async (m) => (m === 'secrets.protection' ? { status: 'os-keyring' } : {}) },
    storage: {
      get: async (k) => (store.has(k) ? structuredClone(store.get(k)) : null),
      set: async (k, v) => store.set(k, structuredClone(v)),
      delete: async (k) => store.delete(k),
    },
    secrets: {
      get: async (k) => secrets.get(k) ?? null,
      set: async (k, v) => secrets.set(k, v),
      delete: async (k) => secrets.delete(k),
    },
    log() {},
  });
  const call = (name, input) => handlers[name](input, {});
  const { id } = await call(REQUESTS.connectionsSave, { name: 'Demo', url: fake.url, org: fake.org, token });
  return { call, id };
}

test('the fake answers the connection check: scopes per token, org name, user', async () => {
  const full = await pluginAgainstFake(TOKENS.full.value);
  const ok = await full.call(REQUESTS.connectionsTest, { id: full.id });
  assert.equal(ok.ok, true);
  assert.equal(ok.org.name, ORG.name);
  assert.deepEqual([...ok.scopes].sort(), [...TOKENS.full.scopes].sort());
  assert.equal(ok.warnings.length, 0);
  deactivate();

  const limited = await pluginAgainstFake(TOKENS.limited.value);
  const res = await limited.call(REQUESTS.connectionsTest, { id: limited.id });
  assert.deepEqual(res.warnings, ['missing scope member:read', 'missing scope team:read']);
});

test('an unknown token gets Sentry-style 401', async () => {
  const res = await fetch(`${fake.url}/api/0/organizations/${fake.org}/issues/`, {
    headers: { Authorization: 'Bearer nope' },
  });
  assert.equal(res.status, 401);
});

test('the endpoints the plugin calls respond: projects, environments, issues, card, tags, stats', async () => {
  const { call, id } = await pluginAgainstFake();
  const projects = await call(REQUESTS.projectsList, { connectionId: id });
  assert.deepEqual(projects.map((p) => p.slug).sort(), PROJECTS.map((p) => p.slug).sort());
  const envs = await call(REQUESTS.environmentsList, { connectionId: id });
  assert.deepEqual(
    envs.map((e) => e.name),
    ENVIRONMENTS,
  );

  const list = await call(REQUESTS.issuesList, { connectionId: id });
  const unresolved = ISSUES.filter((i) => i.status === 'unresolved');
  assert.equal(list.items.length, unresolved.length, 'the default query is is:unresolved');
  assert.equal(list.items[0].shortId, 'WEB-STORE-4F', 'most recent first');

  const featured = fake.issueId('WEB-STORE-4F');
  const issue = await call(REQUESTS.issuesGet, { connectionId: id, id: featured });
  assert.equal(issue.shortId ?? issue.issue?.shortId, 'WEB-STORE-4F');

  const event = await call(REQUESTS.issuesEvent, { connectionId: id, id: featured });
  assert.match(JSON.stringify(event), /CartSummary/, 'the stack trace is there');
  assert.match(JSON.stringify(event), /Navigated to \/cart/, 'the breadcrumbs are there');

  const tags = await call(REQUESTS.issuesTags, { connectionId: id, issueId: featured });
  assert.match(JSON.stringify(tags), /Chrome 126/);

  const stats = await call(REQUESTS.issuesStats, { connectionId: id, issueId: featured, statsPeriod: '24h' });
  assert.equal(stats.totals.events, 1284, 'the total event count of the card');
  assert.equal(stats.totals.users, 412);
  assert.ok(stats.events.length > 10, 'the graph has points');
});

test('the list filters by status, project and text, and actions written by PUT show up in it', async () => {
  const get = async (query) => {
    const res = await fetch(`${fake.url}/api/0/organizations/${fake.org}/issues/?${query}`, {
      headers: { Authorization: `Bearer ${TOKENS.full.value}` },
    });
    return (await res.json()).map((i) => i.shortId);
  };
  assert.deepEqual(await get('query=is:resolved'), ['WEB-STORE-4A']);
  assert.deepEqual(await get('query=is:archived'), ['PAYMENTS-API-1Z']);
  assert.deepEqual(await get('query=is:unresolved&project=13'), [
    'CHECKOUT-WORKER-1B',
    'CHECKOUT-WORKER-1D',
    'CHECKOUT-WORKER-1F',
  ]);
  assert.deepEqual(await get('query=is:unresolved%20zerodivision'), ['PAYMENTS-API-2M']);

  const id = fake.issueId('PAYMENTS-API-2M');
  const put = await fetch(`${fake.url}/api/0/organizations/${fake.org}/issues/?id=${id}`, {
    method: 'PUT',
    body: JSON.stringify({ status: 'resolved' }),
  });
  assert.equal(put.status, 200);
  assert.ok(
    !(await get('query=is:unresolved')).includes('PAYMENTS-API-2M'),
    'a resolved issue leaves the default list',
  );
  await fetch(`${fake.url}/api/0/organizations/${fake.org}/issues/?id=${id}`, {
    method: 'PUT',
    body: JSON.stringify({ status: 'unresolved' }),
  });
});

test('the fake listens on a given port, on 127.0.0.1 only', async () => {
  const other = await startDemoSentry({ port: 0 });
  try {
    assert.match(other.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(other.port > 0);
  } finally {
    await other.close();
  }
});

// ---- scenarios ----

test('the scenario list is valid, small and has unique outputs', () => {
  assert.deepEqual(validateScenarios(), []);
  assert.ok(SCENARIOS.length <= LIMITS.maxFiles);
  assert.equal(new Set(SCENARIOS.map((s) => s.out)).size, SCENARIOS.length);
  assert.ok(SCENARIOS.every((s) => s.theme in THEMES));
});

test('scenario validation catches the mistakes a new entry is likely to have', () => {
  const ok = SCENARIOS.find((s) => s.mode === 'harness');
  const problemsOf = (change) => validateScenarios([{ ...ok, ...change }]).join('\n');
  assert.match(problemsOf({ theme: 'sepia' }), /theme/);
  assert.match(problemsOf({ mode: 'photo' }), /mode/);
  assert.match(problemsOf({ out: 'x.jpg' }), /out must be/);
  assert.match(problemsOf({ out: '../x.png' }), /out must be/);
  assert.match(problemsOf({ frames: [] }), /needs frames/);
  assert.match(problemsOf({ frames: [{ ...ok.frames[0], x: CANVAS.width }] }), /does not fit/);
  assert.match(problemsOf({ frames: [{ ...ok.frames[0], steps: [{ click: '.x' }] }] }), /at least one wait/);
  assert.match(problemsOf({ frames: [{ ...ok.frames[0], steps: [{ wait: '' }] }] }), /step must be/);
  assert.match(validateScenarios([ok, { ...ok, name: 'other' }]).join('\n'), /duplicate output/);
  assert.match(validateScenarios([ok, { ...ok, out: 'other.png' }]).join('\n'), /duplicate name/);
  const tooMany = Array.from({ length: LIMITS.maxFiles + 1 }, (_, i) => ({ ...ok, name: `s${i}`, out: `s${i}.png` }));
  assert.match(validateScenarios(tooMany).join('\n'), /at most 6/);
  const shot = {
    name: 'real-tab',
    out: 'real-tab.png',
    mode: 'shot',
    theme: 'dark',
    surface: 'editor',
    issue: 'WEB-STORE-4F',
    ...CANVAS,
  };
  assert.deepEqual(validateScenarios([shot]), [], 'a shot-mode scenario is valid');
  assert.match(validateScenarios([{ ...shot, width: 1000 }]).join('\n'), /below 1280×800/);
  assert.match(validateScenarios([{ ...shot, issue: 'NOPE-1' }]).join('\n'), /unknown issue/);
});

// ---- PNG size and limits ----

test('readPngSize reads the header and rejects anything else', () => {
  assert.deepEqual(readPngSize(fakePng(1600, 1000)), { width: 1600, height: 1000 });
  assert.throws(
    () => readPngSize(Buffer.from('GIF89a not a png at all, long enough to pass the length check')),
    /not a PNG/,
  );
  assert.throws(() => readPngSize(Buffer.alloc(10)), /not a PNG/);
});

test('checkImages enforces size, bytes per file, file count and the total', () => {
  const good = { name: 'a.png', bytes: fakePng(1600, 1000, 1000) };
  assert.deepEqual(checkImages([good]).problems, []);
  assert.deepEqual(checkImages([good]).rows, [{ name: 'a.png', width: 1600, height: 1000, size: 1000 }]);
  assert.deepEqual(checkImages([{ name: 'edge.png', bytes: fakePng(1280, 800) }]).problems, [], '1280×800 is allowed');
  assert.match(
    checkImages([{ name: 's.png', bytes: fakePng(1279, 800) }]).problems.join(),
    /s\.png: 1279×800 is smaller/,
  );
  assert.match(checkImages([{ name: 's.png', bytes: fakePng(1280, 799) }]).problems.join(), /smaller/);
  assert.match(
    checkImages([{ name: 'big.png', bytes: fakePng(1600, 1000, LIMITS.maxFileBytes + 1) }]).problems.join(),
    /big\.png.*over/,
  );
  assert.deepEqual(checkImages([{ name: 'max.png', bytes: fakePng(1600, 1000, LIMITS.maxFileBytes) }]).problems, []);
  assert.match(checkImages([{ name: 'x.png', bytes: Buffer.from('nope') }]).problems.join(), /not a PNG/);

  const seven = Array.from({ length: 7 }, (_, i) => ({ name: `${i}.png`, bytes: fakePng(1600, 1000, 10) }));
  assert.match(checkImages(seven).problems.join(), /7 screenshots, at most 6/);
});

test('the total limit is 8 MB across files', () => {
  const files = Array.from({ length: 6 }, (_, i) => ({ name: `${i}.png`, bytes: fakePng(1600, 1000, 1_450_000) }));
  assert.match(checkImages(files).problems.join(), /in total is over/);
  assert.deepEqual(checkImages(files.slice(0, 5)).problems, []);
});

test('the screenshots in the repository pass the offline check', async () => {
  const res = await checkExisting({ root: ROOT, outDir: join(ROOT, 'assets', 'screenshots'), scenarios: SCENARIOS });
  assert.deepEqual(res.problems, []);
});

// ---- harness ----

let harnessRoot;
before(async () => {
  harnessRoot = await mkdtemp(join(tmpdir(), 'orca-sentry-harness-'));
  await mkdir(join(harnessRoot, 'panel'));
  await writeFile(
    join(harnessRoot, 'panel', 'sidebar.html'),
    '<!doctype html><html><head><title>s</title></head><body>sidebar</body></html>',
  );
  await writeFile(
    join(harnessRoot, 'panel', 'tab-built.html'),
    '<!doctype html><html><head><title>t</title></head><body>tab</body></html>',
  );
});
after(() => rm(harnessRoot, { recursive: true, force: true }));

test('the harness serves a scene, frame pages with the stub and marker, and forwards plugin.request', async () => {
  const calls = [];
  const harness = await startHarness({
    root: harnessRoot,
    scenarios: SCENARIOS,
    rpc: async (name, input) => {
      calls.push([name, input]);
      if (name === 'issues.get') {
        throw Object.assign(new Error('nope'), { code: 'sentry_unavailable' });
      }
      return { echo: name };
    },
    markerOf: (frame) => ({ connectionId: 'c-1', issueId: `issue-of-${frame.issue}` }),
  });
  try {
    const scene = await (await fetch(harness.sceneUrl('sidebar-dark'))).text();
    assert.equal((scene.match(/<iframe /g) ?? []).length, 3);
    assert.match(scene, /window\.__sceneDone/);
    assert.match(scene, new RegExp(`width: ${CANVAS.width}px`));

    const sidebar = await (await fetch(`${harness.url}/frame/sidebar?scene=sidebar-dark&frame=0`)).text();
    assert.match(sidebar, /window\.orca = /);
    assert.match(sidebar, /--orca-background:#1b1f30/);
    assert.ok(!sidebar.includes('document: {'), 'the sidebar has no document');
    assert.match(sidebar, /animation:none!important/, 'no half-played animations in a shot');

    const tab = await (await fetch(`${harness.url}/frame/tab?scene=tab-light&frame=0`)).text();
    assert.match(tab, /--orca-background:#ffffff/);
    assert.match(tab, /issue-of-WEB-STORE-4F/);

    assert.match(harness.rpcPath, /^\/rpc\/[0-9a-f-]{36}$/, 'a random path per run');
    assert.ok(tab.includes(harness.rpcPath) && sidebar.includes(harness.rpcPath), 'the stub posts to that path');
    const post = (path, body) => fetch(`${harness.url}${path}`, { method: 'POST', body: JSON.stringify(body) });

    const ok = await post(harness.rpcPath, { name: 'issues.list', input: { a: 1 } });
    assert.deepEqual(await ok.json(), { echo: 'issues.list' });
    assert.deepEqual(calls[0], ['issues.list', { a: 1 }]);
    const bad = await post(harness.rpcPath, { name: 'issues.get' });
    assert.equal(bad.status, 500);
    assert.deepEqual(await bad.json(), { message: 'nope', code: 'sentry_unavailable' });

    // Not through the bare /rpc, and nothing but the whitelisted reads even with the token.
    assert.equal((await post('/rpc', { name: 'issues.list' })).status, 404);
    assert.equal((await post('/rpc/not-the-token', { name: 'issues.list' })).status, 404);
    const before = calls.length;
    for (const name of [
      'connections.save',
      'connections.delete',
      'connections.setActive',
      'connections.test',
      'issues.update',
      'tab.open',
      'frame.open',
      'fix.defaults',
      'fix.start',
      'merge.pending',
      'merge.check',
      'merge.resolve',
      'merge.dismiss',
      'autoclose.set',
    ]) {
      const res = await post(harness.rpcPath, { name, input: {} });
      assert.equal(res.status, 403, `${name} is refused`);
      assert.ok(!RPC_ALLOWED.has(name), `${name} is not whitelisted`);
    }
    assert.equal(calls.length, before, 'refused calls never reach the worker');
    assert.ok(
      [
        'connections.list',
        'issues.list',
        'issues.event',
        'members.list',
        'fix.check',
        'mcp.status',
        'autoclose.get',
      ].every((n) => RPC_ALLOWED.has(n)),
    );

    const shotOnly = { name: 'real', out: 'real.png', mode: 'shot', theme: 'dark', surface: 'editor' };
    const other = await startHarness({
      root: harnessRoot,
      scenarios: [shotOnly],
      rpc: async () => ({}),
      markerOf: () => null,
    });
    try {
      assert.equal((await fetch(other.sceneUrl('real'))).status, 404, 'a shot-mode scenario has no scene page');
    } finally {
      await other.close();
    }
    assert.equal((await fetch(`${harness.url}/frame/other?scene=tab-light&frame=0`)).status, 404);
  } finally {
    await harness.close();
  }
});

test('the harness refuses requests for another Host (DNS rebinding)', async () => {
  const harness = await startHarness({
    root: harnessRoot,
    scenarios: SCENARIOS,
    rpc: async () => ({}),
    markerOf: () => null,
  });
  try {
    const status = await new Promise((resolve, reject) => {
      const req = httpRequest(`${harness.url}/scene/tab-light`, { headers: { Host: 'evil.example.com' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 403);
  } finally {
    await harness.close();
  }
});

// ---- command line ----

test('parseArgs: flags, values and mistakes', () => {
  assert.deepEqual(parseArgs([]), {
    check: false,
    outDir: null,
    only: null,
    allowForeign: false,
    overwrite: false,
    fakePort: 0,
    help: false,
  });
  assert.equal(parseArgs(['--overwrite']).overwrite, true);
  for (const bad of ['-1', '65536', '40.5', 'abc', '']) {
    assert.throws(() => parseArgs(['--fake-port', bad]), /integer from 0 to 65535/, `port ${JSON.stringify(bad)}`);
  }
  assert.equal(parseArgs(['--fake-port', '65535']).fakePort, 65535);
  assert.equal(parseArgs(['--fake-port', '0']).fakePort, 0);
  assert.equal(parseArgs(['--check']).check, true);
  assert.equal(parseArgs(['--dry-run']).check, true);
  assert.equal(parseArgs(['--out-dir', '.tmp/shots']).outDir, '.tmp/shots');
  assert.deepEqual(parseArgs(['--only', 'tab-dark,tab-light']).only, ['tab-dark', 'tab-light']);
  assert.equal(parseArgs(['--fake-port', '4000']).fakePort, 4000);
  assert.equal(parseArgs(['--allow-foreign-connections']).allowForeign, true);
  assert.throws(() => parseArgs(['--out-dir']), /needs a value/);
  assert.throws(() => parseArgs(['--nope']), /unknown argument/);
});

test('assertNoOverwrite refuses to replace existing files unless told to', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-sentry-out-'));
  try {
    const list = [{ out: 'a.png' }, { out: 'b.png' }];
    await assertNoOverwrite(dir, list, false); // empty folder: fine
    await writeFile(join(dir, 'b.png'), 'x');
    await assert.rejects(() => assertNoOverwrite(dir, list, false), /b\.png already exist.*--out-dir.*--overwrite/s);
    await assertNoOverwrite(dir, list, true);
    await assertNoOverwrite(dir, [{ out: 'a.png' }], false); // only the scenarios being shot count
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- cropping ----

// An RGBA PNG whose rows use different filters (None, Sub, Up) over a known gradient, written with the real zlib.
function filteredPng(width, height) {
  const pixel = (x, y) => [x % 256, y % 256, (x + y) % 256, 255];
  const rows = [];
  for (let y = 0; y < height; y++) {
    const kind = y % 3; // 0 None, 1 Sub, 2 Up
    const row = Buffer.alloc(1 + width * 4);
    row[0] = kind;
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 4; c++) {
        const cur = pixel(x, y)[c];
        const left = x > 0 ? pixel(x - 1, y)[c] : 0;
        const up = y > 0 ? pixel(x, y - 1)[c] : 0;
        row[1 + x * 4 + c] = (kind === 1 ? cur - left : kind === 2 ? cur - up : cur) & 255;
      }
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Reads a PNG back with a small unfilter (None/Sub/Up only) and checks every chunk's CRC.
function decodeRgba(png) {
  const { width, height } = readPngSize(png);
  const data = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    assert.equal(png.readUInt32BE(at + 8 + length), crc32(png.subarray(at + 4, at + 8 + length)), 'chunk CRC');
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') {
      data.push(png.subarray(at + 8, at + 8 + length));
    }
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const kind = raw[y * (1 + width * 4)];
    for (let i = 0; i < width * 4; i++) {
      const v = raw[y * (1 + width * 4) + 1 + i];
      const left = i >= 4 ? out[y * width * 4 + i - 4] : 0;
      const up = y > 0 ? out[(y - 1) * width * 4 + i] : 0;
      out[y * width * 4 + i] = (v + (kind === 1 ? left : kind === 2 ? up : 0)) & 255;
    }
  }
  return { width, height, pixels: out };
}

test('cropTopLeft keeps the first pixels exactly, whatever filters the rows use', () => {
  const source = filteredPng(40, 30);
  const crop = cropTopLeft(source, 25, 17);
  const a = decodeRgba(source);
  const b = decodeRgba(crop);
  assert.deepEqual([b.width, b.height], [25, 17]);
  for (let y = 0; y < 17; y++) {
    assert.deepEqual(
      b.pixels.subarray(y * 25 * 4, (y + 1) * 25 * 4),
      a.pixels.subarray(y * 40 * 4, y * 40 * 4 + 25 * 4),
      `row ${y}`,
    );
  }
  assert.deepEqual(readPngSize(cropTopLeft(source, 40, 30)), { width: 40, height: 30 }, 'same size: a plain copy');
  assert.throws(() => cropTopLeft(source, 41, 30), /cannot crop/);
  assert.throws(() => cropTopLeft(Buffer.from('nope'.repeat(10)), 1, 1), /not a PNG/);
});
