import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { VENDORS, banner, build, bundleVendor, readVendor } from '../tools/build.mjs';
import { PACKAGES, vendor } from '../tools/vendor.mjs';

const script = (html) => html.match(/<script type="module">\n([\s\S]*)\n<\/script>/)[1];
const VENDOR = { name: 'demo', dir: 'vendor/demo', entry: 'index.js' };

test('vendor: каталог — только ESM .js, LICENSE и VERSION; VENDORS и PACKAGES согласованы', () => {
  assert.deepEqual(VENDORS.map((v) => v.name).sort(), Object.keys(PACKAGES).sort());
  for (const v of VENDORS) {
    const names = readdirSync(new URL(`../panel/${v.dir}/`, import.meta.url));
    assert.ok(names.includes('LICENSE') && names.includes('VERSION'), `${v.dir}: LICENSE и VERSION`);
    const { files } = readVendor(v);
    assert.deepEqual(
      names.filter((n) => n !== 'LICENSE' && n !== 'VERSION').sort(),
      files.map((f) => f.file).sort(),
      `${v.dir}: только .js`,
    );
    for (const { file, source } of files) {
      assert.ok(file.endsWith('.js'), file);
      assert.doesNotMatch(
        source,
        /^import .* from '/m,
        `${file}: исходник пакета без одинарных кавычек — не наш формат`,
      );
    }
    assert.match(readFileSync(new URL(`../panel/${v.dir}/VERSION`, import.meta.url), 'utf8'), /^\d+\.\d+\.\d+\n$/);
  }
});

test('vendor: скрипт обновления отвергает неизвестный вендор и неточную версию без обращения к сети', () => {
  assert.throws(() => vendor('nope', '1.0.0'), /неизвестный вендор/);
  assert.throws(() => vendor('query-core', '^5'), /нужна точная/);
  assert.throws(() => vendor('query-core', undefined), /нужна точная/);
  for (const name of ['constructor', '__proto__', 'toString']) {
    assert.throws(() => vendor(name, '1.0.0'), /неизвестный вендор/, name);
  }
});

test('vendor: собранная страница — вендор в своей области видимости, внутренние имена не видны, process.env нет', () => {
  for (const [out, html] of Object.entries(build())) {
    const js = script(html);
    assert.match(js, /^const __vendor_query_core = /m, `${out}: объект вендора`);
    assert.doesNotMatch(js, /\bprocess\.env\b/, `${out}: process.env`);
    for (const v of VENDORS) {
      assert.ok(html.includes(banner(`${v.dir}/LICENSE`)), `${out}: LICENSE ${v.name}`);
      for (const { file } of readVendor(v).files) {
        assert.ok(html.includes(banner(`${v.dir}/${file}`)), `${out}: ${v.dir}/${file}`);
      }
    }
    // Всё до старта в app.js выполняется как сборка в браузере; имён пакета в области модулей панели нет.
    const at = js.indexOf('router.mount(() => layout.show(router.current));');
    assert.ok(at > 0, `${out}: маркер старта в app.js`);
    const head = js.slice(0, at);
    const probe = new Function(
      `'use strict';\n${head}\nreturn [typeof getDefaultState, typeof isServer, typeof QueryClient, typeof __vendor_query_core.QueryClient];`,
    );
    assert.deepEqual(probe(), ['undefined', 'undefined', 'undefined', 'function'], `${out}: видимость имён`);
  }
});

// Вендор из собранной страницы; 'use strict' — на странице модуль строгий.
const loadVendor = () => {
  const js = script(build()['sidebar.html']);
  const start = js.indexOf(banner('vendor/query-core/LICENSE'));
  const end = js.indexOf(banner('i18n.js'));
  assert.ok(start >= 0 && end > start, 'блок вендора в странице');
  return new Function(`'use strict';\n${js.slice(start, end)}\nreturn __vendor_query_core;`)();
};

async function exercise({ QueryClient, QueryObserver, environmentManager }, server) {
  assert.equal(environmentManager.isServer(), server, server ? 'серверная ветка' : 'браузерная ветка');
  const client = new QueryClient();
  try {
    let calls = 0;
    const queryFn = async () => {
      calls += 1;
      return { id: 'ORC-1' };
    };
    assert.deepEqual(await client.fetchQuery({ queryKey: ['issue', 1], queryFn }), { id: 'ORC-1' });
    assert.deepEqual(await client.fetchQuery({ queryKey: ['issue', 1], queryFn, staleTime: 1000 }), { id: 'ORC-1' });
    assert.equal(calls, 1, 'второй вызов — из кэша');
    assert.deepEqual(client.getQueryData(['issue', 1]), { id: 'ORC-1' });
    const seen = [];
    const observer = new QueryObserver(client, { queryKey: ['issue', 2], queryFn });
    const off = observer.subscribe((r) => seen.push(r.status));
    await client.fetchQuery({ queryKey: ['issue', 2], queryFn });
    off();
    assert.ok(seen.includes('success'), `наблюдатель видит success: ${seen}`);
  } finally {
    client.clear();
  }
}

test('vendor: QueryClient из собранного кода создаётся, fetchQuery с фейковым queryFn возвращает данные (Node, серверная ветка)', async () => {
  await exercise(loadVendor(), true);
});

test('vendor: то же в браузерной ветке — window/document подставлены, isServer === false', async () => {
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

test('vendor: размер собранной страницы не больше 768 KiB (ADR 0014 п. 7)', () => {
  for (const [out, html] of Object.entries(build())) {
    assert.ok(Buffer.byteLength(html) <= 768 * 1024, `${out}: ${(Buffer.byteLength(html) / 1024).toFixed(0)} KiB`);
  }
});

const files = (o) => Object.entries(o).map(([file, source]) => ({ file, source }));

test('bundleVendor: одноимённые имена разных файлов изолированы, алиасы и порядок по графу импортов', () => {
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
  assert.equal(c(), 3, 'c.js: same = 2, x из a.js');
});

test('bundleVendor: process.env.NODE_ENV → "production", прочий process.env и чужие формы import/export — ошибка', () => {
  const run = (index, extra = {}) => bundleVendor(VENDOR, files({ 'index.js': index, ...extra }), 'MIT');
  assert.match(
    run('const dev = process.env.NODE_ENV !== "production";\nexport { dev };\n'),
    /"production" !== "production"/,
  );
  assert.throws(() => run('const k = process.env.KEY;\nexport { k };\n'), /process\.env кроме NODE_ENV/);
  assert.throws(() => run('export const a = 1;\n'), /не в форме/);
  assert.throws(() => run('export * from "./a.js";\n', { 'a.js': 'const a = 1;\nexport { a };\n' }), /не в форме/);
  assert.throws(() => run("import { a } from './a.js';\nexport { a };\n"), /не в форме/);
});

test('bundleVendor: цикл, лишний файл, битый импорт и переприсваиваемый экспорт — ошибка', () => {
  const bundle = (o) => bundleVendor(VENDOR, files(o), 'MIT');
  assert.throws(
    () =>
      bundle({
        'index.js': 'import { a } from "./a.js";\nexport { a };\n',
        'a.js': 'import { b } from "./b.js";\nconst a = 1;\nexport { a };\n',
        'b.js': 'import { a } from "./a.js";\nconst b = 1;\nexport { b };\n',
      }),
    /цикл импортов/,
  );
  assert.throws(
    () => bundle({ 'index.js': 'const a = 1;\nexport { a };\n', 'extra.js': 'const e = 1;\nexport { e };\n' }),
    /не достижимы/,
  );
  assert.throws(() => bundle({ 'index.js': 'import { a } from "./nope.js";\nexport { a };\n' }), /файла нет в вендоре/);
  assert.throws(
    () =>
      bundle({ 'index.js': 'import { z } from "./a.js";\nexport { z };\n', 'a.js': 'const a = 1;\nexport { a };\n' }),
    /не экспортирует z/,
  );
  // Экспорт — только const/function/class/var X = class|function|{: иное устарело бы после снимка деструктуризацией.
  for (const code of [
    'let n = 0;\nconst inc = () => { n++; };\nexport { n, inc };\n',
    'var n;\nfunction f() { n = 1; }\nexport { n, f };\n',
    'var n = 0;\nn = 1;\nexport { n };\n',
  ]) {
    assert.throws(() => bundle({ 'index.js': code }), /не const\/function\/class/, code);
  }
  assert.match(
    bundle({ 'index.js': 'const c = 1;\nfunction f() {}\nclass K {}\nvar o = {};\nexport { c, f, K, o };\n' }),
    /var o = \{\}/,
  );
  assert.match(bundle({ 'index.js': 'var K = class {};\nexport { K };\n' }), /var K = class/);
  assert.throws(() => bundleVendor(VENDOR, files({ 'other.js': '' }), 'MIT'), /entry вендора demo не найден/);
  assert.throws(() => bundleVendor(VENDOR, files({ 'index.js': '' }), 'a */ b'), /оборвёт комментарий/);
});
