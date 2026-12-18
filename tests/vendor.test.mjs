import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { VENDORS, banner, build, bundleVendor, readVendor } from '../tools/build.mjs';
import { PACKAGES, vendor } from '../tools/vendor.mjs';

const script = (html) => html.match(/<script type="module">\n([\s\S]*)\n<\/script>/)[1];
const VENDOR = { name: 'demo', dir: 'vendor/demo', entry: 'index.js' };

test('vendor: directory holds only ESM .js, LICENSE and VERSION; VENDORS and PACKAGES agree', () => {
  assert.deepEqual(VENDORS.map((v) => v.name).sort(), Object.keys(PACKAGES).sort());
  for (const v of VENDORS) {
    const names = readdirSync(new URL(`../panel/${v.dir}/`, import.meta.url));
    assert.ok(names.includes('LICENSE') && names.includes('VERSION'), `${v.dir}: LICENSE and VERSION`);
    const { files } = readVendor(v);
    assert.deepEqual(
      names.filter((n) => n !== 'LICENSE' && n !== 'VERSION').sort(),
      files.map((f) => f.file).sort(),
      `${v.dir}: .js only`,
    );
    for (const { file, source } of files) {
      assert.ok(file.endsWith('.js'), file);
      assert.doesNotMatch(
        source,
        /^import .* from '/m,
        `${file}: package source without single quotes — not our format`,
      );
    }
    assert.match(readFileSync(new URL(`../panel/${v.dir}/VERSION`, import.meta.url), 'utf8'), /^\d+\.\d+\.\d+\n$/);
  }
});

test('vendor: update script rejects an unknown vendor and an inexact version without touching the network', () => {
  assert.throws(() => vendor('nope', '1.0.0'), /unknown vendor/);
  assert.throws(() => vendor('query-core', '^5'), /exact version required/);
  assert.throws(() => vendor('query-core', undefined), /exact version required/);
  for (const name of ['constructor', '__proto__', 'toString']) {
    assert.throws(() => vendor(name, '1.0.0'), /unknown vendor/, name);
  }
});

test('vendor: built page — vendor in its own scope, internal names not visible, no process.env', () => {
  for (const [out, html] of Object.entries(build())) {
    const js = script(html);
    assert.match(js, /^const __vendor_query_core = /m, `${out}: vendor object`);
    assert.doesNotMatch(js, /\bprocess\.env\b/, `${out}: process.env`);
    for (const v of VENDORS) {
      assert.ok(html.includes(banner(`${v.dir}/LICENSE`)), `${out}: LICENSE ${v.name}`);
      for (const { file } of readVendor(v).files) {
        assert.ok(html.includes(banner(`${v.dir}/${file}`)), `${out}: ${v.dir}/${file}`);
      }
    }
    // Everything before the start in app.js runs as the build does in the browser; package names are not in the panel module scope.
    const at = js.indexOf('router.mount(() => layout.show(router.current));');
    assert.ok(at > 0, `${out}: start marker in app.js`);
    const head = js.slice(0, at);
    const probe = new Function(
      `'use strict';\n${head}\nreturn [typeof getDefaultState, typeof isServer, typeof QueryClient, typeof __vendor_query_core.QueryClient];`,
    );
    assert.deepEqual(probe(), ['undefined', 'undefined', 'undefined', 'function'], `${out}: name visibility`);
  }
});

// Vendor from the built page; 'use strict' because a module is strict on the page.
const loadVendor = () => {
  const js = script(build()['sidebar.html']);
  const start = js.indexOf(banner('vendor/query-core/LICENSE'));
  const end = js.indexOf(banner('i18n.js'));
  assert.ok(start >= 0 && end > start, 'vendor block in the page');
  return new Function(`'use strict';\n${js.slice(start, end)}\nreturn __vendor_query_core;`)();
};

async function exercise({ QueryClient, QueryObserver, environmentManager }, server) {
  assert.equal(environmentManager.isServer(), server, server ? 'server branch' : 'browser branch');
  const client = new QueryClient();
  try {
    let calls = 0;
    const queryFn = async () => {
      calls += 1;
      return { id: 'ORC-1' };
    };
    assert.deepEqual(await client.fetchQuery({ queryKey: ['issue', 1], queryFn }), { id: 'ORC-1' });
    assert.deepEqual(await client.fetchQuery({ queryKey: ['issue', 1], queryFn, staleTime: 1000 }), { id: 'ORC-1' });
    assert.equal(calls, 1, 'second call comes from the cache');
    assert.deepEqual(client.getQueryData(['issue', 1]), { id: 'ORC-1' });
    const seen = [];
    const observer = new QueryObserver(client, { queryKey: ['issue', 2], queryFn });
    const off = observer.subscribe((r) => seen.push(r.status));
    await client.fetchQuery({ queryKey: ['issue', 2], queryFn });
    off();
    assert.ok(seen.includes('success'), `observer sees success: ${seen}`);
  } finally {
    client.clear();
  }
}

test('vendor: QueryClient from the built code is created, fetchQuery with a fake queryFn returns data (Node, server branch)', async () => {
  await exercise(loadVendor(), true);
});

test('vendor: same in the browser branch — window/document stubbed, isServer === false', async () => {
  const had = { window: 'window' in globalThis, document: 'document' in globalThis };
  const prev = { window: globalThis.window, document: globalThis.document };
  const listeners = { addEventListener() {}, removeEventListener() {} };
  globalThis.window = { ...listeners };
  globalThis.document = { ...listeners, visibilityState: 'visible' };
  try {
    await exercise(loadVendor(), false);
  } finally {
    for (const k of ['window', 'document']) {
      if (had[k]) {
        globalThis[k] = prev[k];
      } else {
        delete globalThis[k];
      }
    }
  }
});

test('vendor: built page is at most 768 KiB (ADR 0014 item 7)', () => {
  for (const [out, html] of Object.entries(build())) {
    assert.ok(Buffer.byteLength(html) <= 768 * 1024, `${out}: ${(Buffer.byteLength(html) / 1024).toFixed(0)} KiB`);
  }
});

const files = (o) => Object.entries(o).map(([file, source]) => ({ file, source }));

test('bundleVendor: same names in different files are isolated, aliases and order follow the import graph', () => {
  const code = bundleVendor(
    VENDOR,
    files({
      'index.js': 'import { a as b } from "./a.js";\nimport { c } from "./c.js";\nexport { b as top, c };\n',
      'c.js': 'import { x } from "./a.js";\nconst same = 2;\nconst c = () => x + same;\nexport { c };\n',
      'a.js': 'const same = 1;\nconst a = () => same;\nconst x = 1;\nexport { a, x };\n//# sourceMappingURL=a.js.map\n',
    }),
    'MIT',
  );
  assert.ok(
    code.indexOf('demo/a.js') < code.indexOf('demo/c.js') && code.indexOf('demo/c.js') < code.indexOf('demo/index.js'),
  );
  assert.doesNotMatch(code, /sourceMappingURL/);
  assert.match(code, /const \{ a: b \} = __m_a;/);
  const { top, c } = new Function(`${code}\nreturn __vendor_demo;`)();
  assert.equal(top(), 1, 'a.js: same = 1');
  assert.equal(c(), 3, 'c.js: same = 2, x from a.js');
});

test('bundleVendor: process.env.NODE_ENV → "production", other process.env and foreign import/export forms are errors', () => {
  const run = (index, extra = {}) => bundleVendor(VENDOR, files({ 'index.js': index, ...extra }), 'MIT');
  assert.match(
    run('const dev = process.env.NODE_ENV !== "production";\nexport { dev };\n'),
    /"production" !== "production"/,
  );
  assert.throws(() => run('const k = process.env.KEY;\nexport { k };\n'), /process\.env other than NODE_ENV/);
  assert.throws(() => run('export const a = 1;\n'), /not in the/);
  assert.throws(() => run('export * from "./a.js";\n', { 'a.js': 'const a = 1;\nexport { a };\n' }), /not in the/);
  assert.throws(() => run("import { a } from './a.js';\nexport { a };\n"), /not in the/);
});

test('bundleVendor: cycle, extra file, broken import and reassignable export are errors', () => {
  const bundle = (o) => bundleVendor(VENDOR, files(o), 'MIT');
  assert.throws(
    () =>
      bundle({
        'index.js': 'import { a } from "./a.js";\nexport { a };\n',
        'a.js': 'import { b } from "./b.js";\nconst a = 1;\nexport { a };\n',
        'b.js': 'import { a } from "./a.js";\nconst b = 1;\nexport { b };\n',
      }),
    /import cycle/,
  );
  assert.throws(
    () => bundle({ 'index.js': 'const a = 1;\nexport { a };\n', 'extra.js': 'const e = 1;\nexport { e };\n' }),
    /not reachable/,
  );
  assert.throws(
    () => bundle({ 'index.js': 'import { a } from "./nope.js";\nexport { a };\n' }),
    /no such file in the vendor/,
  );
  assert.throws(
    () =>
      bundle({ 'index.js': 'import { z } from "./a.js";\nexport { z };\n', 'a.js': 'const a = 1;\nexport { a };\n' }),
    /does not export z/,
  );
  // Export is only const/function/class/var X = class|function|{: anything else would go stale after the destructuring snapshot.
  for (const code of [
    'let n = 0;\nconst inc = () => { n++; };\nexport { n, inc };\n',
    'var n;\nfunction f() { n = 1; }\nexport { n, f };\n',
    'var n = 0;\nn = 1;\nexport { n };\n',
  ]) {
    assert.throws(() => bundle({ 'index.js': code }), /not const\/function\/class/, code);
  }
  assert.match(
    bundle({ 'index.js': 'const c = 1;\nfunction f() {}\nclass K {}\nvar o = {};\nexport { c, f, K, o };\n' }),
    /var o = \{\}/,
  );
  assert.match(bundle({ 'index.js': 'var K = class {};\nexport { K };\n' }), /var K = class/);
  assert.throws(() => bundleVendor(VENDOR, files({ 'other.js': '' }), 'MIT'), /entry of vendor demo not found/);
  assert.throws(() => bundleVendor(VENDOR, files({ 'index.js': '' }), 'a */ b'), /would cut the comment short/);
});
