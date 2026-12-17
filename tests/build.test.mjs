import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  KIT,
  LAYERS,
  MODULES,
  PAGES,
  STYLES,
  banner,
  build,
  bundleKit,
  bundleModules,
  bundleStyles,
  inlinePage,
  listCss,
  prepareAssets,
} from '../tools/build.mjs';
import { REQUESTS } from '../worker/protocol.mjs';

const HTML =
  '<html><head></head><body><link rel="stylesheet" href="app.css" /><script type="module" src="app.js"></script></body></html>';

test('build: страницы — по записи PAGES на каждую, сборка детерминирована', () => {
  const pages = build();
  assert.deepEqual(
    Object.keys(pages),
    PAGES.map(([, out]) => out),
  );
  assert.deepEqual(build(), pages, 'сборка детерминирована');
});

test('build: каждый исходник — блок под своим баннером, в порядке STYLES, вендоров, kit, i18n.js и MODULES', () => {
  for (const [out, html] of Object.entries(build())) {
    const order = [...html.matchAll(/^\/\* ==== (\S+) ==== \*\/$/gm)].map((m) => m[1].replace(/^panel\//, ''));
    const vendors = order.filter((f) => f.startsWith('vendor/'));
    const kit = order.filter((f) => f.startsWith('kit/'));
    assert.deepEqual(
      order.filter((f) => !f.startsWith('vendor/') && !f.startsWith('kit/')),
      [...STYLES.map(([, f]) => f), 'i18n.js', ...MODULES],
      `${out}: баннеры`,
    );
    assert.deepEqual(kit, KIT, `${out}: kit — по порядку KIT, пути от корня репо`);
    const vendorsAt = order.indexOf(vendors[0]);
    assert.deepEqual(order.slice(vendorsAt, vendorsAt + vendors.length), vendors, `${out}: вендоры идут подряд`);
    assert.deepEqual(
      order.slice(vendorsAt + vendors.length, vendorsAt + vendors.length + kit.length),
      kit,
      `${out}: kit сразу за вендорами`,
    );
    assert.ok(order.indexOf('i18n.js') === vendorsAt + vendors.length + kit.length, `${out}: i18n.js сразу за kit`);
  }
  assert.equal(banner('views/issues.js'), '/* ==== panel/views/issues.js ==== */');
  assert.equal(banner('kit/panel/store.js'), '/* ==== kit/panel/store.js ==== */');
});

test('build: исходное форматирование модуля сохранено — тело модуля в сборке совпадает с файлом без import/export', () => {
  const html = build()['sidebar.html'];
  const source = readFileSync(new URL('../panel/views/issues.js', import.meta.url), 'utf8');
  const body = source
    .replace(/^import\b[^;]*?\bfrom\s+'[^']+';[ \t]*\r?\n/gm, '')
    .replace(/^export (?=(?:async function|function|const|let|class)\b)/gm, '')
    .trim();
  assert.ok(html.includes(`${banner('views/issues.js')}\n${body}\n`), 'views/issues.js — как в исходнике');
});

test('build: страница самодостаточна — без внешних app.css/app.js, протокол подставлен', () => {
  const html = build()['sidebar.html'];
  assert.doesNotMatch(html, /href="app\.css"|src="app\.js"/);
  assert.match(html, /<style>[\s\S]*--orca-background[\s\S]*<\/style>/);
  assert.ok(html.includes(`/*@protocol*/ ${JSON.stringify(REQUESTS)} /*@end*/`));
  assert.match(html, /Не редактировать/);
});

test('build: </style и </script внутри исходников экранируются', () => {
  const { css, js } = prepareAssets(
    'a::after { content: "</style>" }',
    'const R = /*@protocol*/ {} /*@end*/\nconst s = "</SCRIPT>"',
    { ping: 'ping' },
  );
  const html = inlinePage(HTML, css, js, 'x.html');
  assert.equal(html.match(/<\/style/gi).length, 1);
  assert.equal(html.match(/<\/script/gi).length, 1);
  assert.ok(html.includes('<\\/style>') && html.includes('"<\\/script>"'));
  assert.ok(js.includes('/*@protocol*/ {"ping":"ping"} /*@end*/'));
});

test('build: падает, если в исходнике нет ожидаемых тегов или плейсхолдера', () => {
  assert.throws(() => inlinePage('<html><head></head></html>', '', '', 'bad.html'), /bad\.html/);
  assert.throws(() => prepareAssets('', 'const R = {}'), /плейсхолдера/);
});

test('build: i18n.js и оба каталога переводов заинлайнены в каждую собранную страницу', () => {
  const catalogs = JSON.parse(readFileSync(new URL('../locales/ru.json', import.meta.url), 'utf8'));
  for (const [out, html] of Object.entries(build())) {
    assert.doesNotMatch(html, /src="i18n\.js"/, `${out}: внешнего i18n.js нет`);
    assert.match(html, /function pickLocale\(/, `${out}: i18n.js внутри`);
    assert.doesNotMatch(html, /^export /m, `${out}: export срезан`);
    assert.ok(
      html.includes(`"connections": {\n      "title": ${JSON.stringify(catalogs.connections.title)}`),
      `${out}: ru`,
    );
    assert.ok(html.includes('"connections": {\n      "title": "Connections"'), `${out}: en`);
    assert.ok(html.indexOf('function pickLocale(') < html.indexOf('const REQ ='), `${out}: i18n.js раньше app.js`);
  }
});

const panelDir = new URL('../panel/', import.meta.url);
const listJs = (dir) =>
  readdirSync(new URL(`${dir}/`, panelDir))
    .filter((f) => f.endsWith('.js'))
    .map((f) => `${dir}/${f}`);

test('build: MODULES — все модули core/, views/ и layouts/ плюс shell.js и app.js, без лишнего; вход последним', () => {
  const onDisk = [...listJs('core'), ...listJs('views'), ...listJs('layouts'), 'shell.js', 'app.js'].sort();
  assert.deepEqual([...MODULES].sort(), onDisk, 'новый модуль — строка в MODULES (tools/build.mjs)');
  assert.equal(MODULES.at(-1), 'app.js');
});

test('build: модуль панели — не больше 700 строк (одна ответственность)', () => {
  for (const file of MODULES) {
    const lines = readFileSync(new URL(file, panelDir), 'utf8').split('\n').length;
    assert.ok(lines <= 700, `panel/${file}: ${lines} строк`);
  }
});

test('build: import/export срезаны, код модулей — одним куском без дублей имён', () => {
  const html = build()['sidebar.html'];
  assert.doesNotMatch(html, /^import\b/m, 'import срезан');
  assert.doesNotMatch(html, /^export\b/m, 'export срезан');
  const modules = [
    {
      file: 'core/a.js',
      source: "import { b } from './b.js';\nimport { t } from '../i18n.js';\nexport const a = () => b();\n",
    },
    { file: 'core/b.js', source: 'export function b() {}\nexport async function c() {}\n' },
  ];
  const code = bundleModules(modules);
  assert.equal(
    code,
    '/* ==== panel/core/a.js ==== */\nconst a = () => b();\n\n/* ==== panel/core/b.js ==== */\nfunction b() {}\nasync function c() {}\n',
  );
  assert.throws(
    () => bundleModules([...modules, { file: 'views/x.js', source: 'const a = 1;\n' }]),
    /a уже объявлен в core\/a\.js/,
  );
  assert.throws(
    () => bundleModules([{ file: 'views/x.js', source: "import { z } from '../core/z.js';\n" }]),
    /нет в MODULES/,
  );
});

// Граф импортов (ADR 0014 п. 8): узлы — модули панели (MODULES, i18n.js) и kit (KIT), рёбра — их import; пути от корня репо.
const repoRoot = new URL('../', import.meta.url);
const IMPORT_SPEC = /^\s*import\b[^;'"`]*?\bfrom\s+'([^']+)'|^\s*import\s+'([^']+)'/gm;

const importGraph = () => {
  const files = [...MODULES.map((m) => `panel/${m}`), 'panel/i18n.js', ...KIT];
  return new Map(
    files.map((file) => {
      const source = readFileSync(new URL(file, repoRoot), 'utf8');
      const deps = [...source.matchAll(IMPORT_SPEC)].map((m) =>
        path.posix.join(path.posix.dirname(file), m[1] ?? m[2]),
      );
      return [file, deps];
    }),
  );
};

/** Первый цикл графа (Map узел → зависимости) как цепочка a → b → … → a; null, если циклов нет. */
function findCycle(graph) {
  const state = new Map(); // 1 — в обходе, 2 — разобран
  const stack = [];
  const visit = (node) => {
    state.set(node, 1);
    stack.push(node);
    for (const dep of graph.get(node) ?? []) {
      if (state.get(dep) === 1) {
        return [...stack.slice(stack.indexOf(dep)), dep];
      }
      if (!state.has(dep)) {
        const cycle = visit(dep);
        if (cycle) {
          return cycle;
        }
      }
    }
    stack.pop();
    state.set(node, 2);
    return null;
  };
  for (const node of graph.keys()) {
    if (!state.has(node)) {
      const cycle = visit(node);
      if (cycle) {
        return cycle;
      }
    }
  }
  return null;
}

test('findCycle: находит цикл и самоимпорт, не ругается на ромб', () => {
  const g = (o) => new Map(Object.entries(o));
  assert.deepEqual(findCycle(g({ a: ['b'], b: ['c'], c: ['a'] })), ['a', 'b', 'c', 'a']);
  assert.deepEqual(findCycle(g({ a: ['a'] })), ['a', 'a']);
  assert.equal(findCycle(g({ a: ['b', 'c'], b: ['d'], c: ['d'], d: [] })), null);
});

test('граф импортов панели: без циклов; импорт разрешается в известный модуль (kit не берёт из плагина — kit-boundary)', () => {
  const graph = importGraph();
  for (const [file, deps] of graph) {
    for (const dep of deps) {
      assert.ok(graph.has(dep) || dep.startsWith('panel/vendor/'), `${file}: импорт ${dep} — модуля нет в MODULES/KIT`);
    }
  }
  const cycle = findCycle(graph);
  assert.equal(cycle, null, `цикл импортов: ${cycle?.join(' → ')}`);
});

test('граф импортов панели: в MODULES зависимость стоит раньше зависимого', () => {
  const order = MODULES.map((m) => `panel/${m}`);
  const late = [];
  for (const [file, deps] of importGraph()) {
    for (const dep of deps.filter((d) => order.includes(d) && order.includes(file))) {
      if (order.indexOf(dep) > order.indexOf(file)) {
        late.push(`${file} → ${dep}`);
      }
    }
  }
  assert.deepEqual(late, []);
});

test('build: порядок склейки — код верхнего уровня собранной страницы выполняется без ReferenceError/TDZ', () => {
  // const одного модуля, нужный другому при вычислении, не должен быть в TDZ. Выполняем всё до старта в app.js (там уже
  // DOM): top-level const и function тела не трогают document/window.
  const script = build()['sidebar.html'].match(/<script type="module">\n([\s\S]*)\n<\/script>/)[1];
  const marker = 'router.mount(() => layout.show(router.current));';
  assert.ok(script.includes(marker), 'маркер старта в app.js');
  assert.doesNotThrow(() => new Function(script.slice(0, script.indexOf(marker)))());
});

test('панель: модули без побочных эффектов при импорте — грузятся в Node без DOM', async (ctx) => {
  ctx.mock.method(console, 'warn', () => {}); // каталоги переводов в исходниках пустые — t() предупреждает о ключах
  for (const file of MODULES.filter((f) => f !== 'app.js')) {
    await import(new URL(file, panelDir));
  }
});

const readPanel = (file) => readFileSync(new URL(file, panelDir), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const cssSources = () => Object.fromEntries(STYLES.map(([, file]) => [file, readPanel(file)]));

test('build: STYLES — все .css под panel/ без лишнего; слои объявлены, theme первым, layout последним', () => {
  assert.deepEqual(STYLES.map(([, f]) => f).sort(), listCss().sort(), 'новый .css — строка в STYLES (tools/build.mjs)');
  assert.equal(new Set(STYLES.map(([, f]) => f)).size, STYLES.length, 'файл — ровно в одном слое');
  assert.equal(LAYERS[0], 'theme');
  assert.equal(LAYERS.at(-1), 'layout');
  const rank = STYLES.map(([layer]) => LAYERS.indexOf(layer));
  assert.ok(!rank.includes(-1), 'слой записи STYLES есть в LAYERS');
  assert.deepEqual(
    rank,
    [...rank].sort((a, b) => a - b),
    'файлы идут по слоям — порядок склейки = порядок каскада',
  );
  for (const layer of LAYERS) {
    assert.ok(
      STYLES.some(([l]) => l === layer),
      `слой ${layer} без файлов`,
    );
  }
});

test('build: порядок слоёв объявлен один раз первой строкой, каждый файл — в одном @layer, правил вне слоёв нет', () => {
  const css = build()['sidebar.html'].match(/<style>\n([\s\S]*?)\n<\/style>/)[1];
  assert.ok(css.startsWith(`@layer ${LAYERS.join(', ')};\n`));
  assert.equal(css.match(/@layer [\w, ]+;/g).length, 1, 'порядок слоёв — одно объявление');
  const blocks = [...css.matchAll(/^@layer (\w+) \{$/gm)].map((m) => m[1]);
  assert.deepEqual(
    blocks,
    STYLES.map(([layer]) => layer),
  );
  // Верхний уровень (глубина скобок 0) — только @layer-заявления и их блоки.
  let depth = 0;
  let head = '';
  const tops = [];
  for (const ch of stripComments(css)) {
    if (ch === '{' && depth++ === 0) {
      tops.push(head.trim());
      head = '';
    } else if (ch === '}') {
      depth--;
    } else if (depth === 0) {
      head += ch;
    }
  }
  assert.equal(depth, 0, 'скобки сбалансированы');
  assert.equal(head.trim().replace(/@layer [\w, ]+;/, ''), '', 'после блоков ничего нет');
  assert.ok(
    tops.every((t) => /^(?:@layer [\w, ]+;\s*)?@layer \w+$/.test(t)),
    `неслоёные правила: ${tops}`,
  );
  for (const [, file] of STYLES) {
    assert.doesNotMatch(
      readPanel(file),
      /@layer|@import|@scope/,
      `${file}: слой ставит build, @import/@scope не нужны`,
    );
  }
});

test('build: .css вне STYLES и запись STYLES без файла — ошибка сборки', () => {
  const sources = { 'styles/a.css': 'a {}', 'views/b.css': 'b {}' };
  assert.equal(
    bundleStyles(
      [
        ['theme', 'styles/a.css'],
        ['views', 'views/b.css'],
      ],
      sources,
      ['theme', 'views'],
    ),
    '@layer theme, views;\n\n/* ==== panel/styles/a.css ==== */\n@layer theme {\na {}\n}\n\n/* ==== panel/views/b.css ==== */\n@layer views {\nb {}\n}\n',
  );
  const one = [['theme', 'styles/a.css']];
  assert.throws(() => bundleStyles(one, sources, ['theme']), /views\/b\.css: \.css без записи в STYLES/);
  assert.throws(() => bundleStyles([...one, ['theme', 'styles/gone.css']], sources, ['theme']), /gone\.css: запись/);
  assert.throws(() => bundleStyles([['nope', 'styles/a.css']], sources, ['theme']), /слой 'nope'/);
  assert.throws(() => bundleStyles([...one, ...one], sources, ['theme']), /дважды/);
});

test('build: файл стилей — не больше 400 строк (одна область)', () => {
  for (const [, file] of STYLES) {
    const lines = readPanel(file).split('\n').length;
    assert.ok(lines <= 400, `panel/${file}: ${lines} строк`);
  }
});

test('стили: цвет и --orca-* — только в слое темы; переменные объявляют theme.css и tokens.css', () => {
  const NAMED =
    /\b(white|black|red|green|blue|gray|grey|orange|yellow|purple|pink|silver|navy|teal|maroon|olive|lime|aqua|fuchsia|brown|gold|cyan|magenta)\b/i;
  // --lvl — параметр одного компонента (.issue задаёт цвет полосы уровня), не токен: объявляется там, где используется.
  const LOCAL_VARS = new Set(['--lvl']);
  for (const [layer, file] of STYLES) {
    const css = stripComments(readPanel(file));
    if (file !== 'styles/theme.css') {
      assert.doesNotMatch(css, /--orca-/, `${file}: --orca-* только в theme.css`);
      assert.doesNotMatch(
        css,
        /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i,
        `${file}: литерал цвета`,
      );
      const values = [...css.matchAll(/:\s*([^;{}]+)[;}]/g)].map((m) => m[1]).join('\n');
      assert.doesNotMatch(values, NAMED, `${file}: именованный цвет`);
    }
    if (layer !== 'theme' && layer !== 'tokens') {
      const declared = [...css.matchAll(/(?:^|[;{\s])(--[\w-]+)\s*:/g)]
        .map((m) => m[1])
        .filter((v) => !LOCAL_VARS.has(v));
      assert.deepEqual(declared, [], `${file}: переменные объявляют только theme.css и tokens.css`);
    }
  }
  assert.ok(cssSources()['styles/theme.css'].includes('--orca-background'));
});

const rootDir = new URL('../', import.meta.url);
const kitFiles = readdirSync(new URL('kit/panel/', rootDir))
  .filter((f) => f.endsWith('.js'))
  .map((f) => `kit/panel/${f}`);

test('build: KIT — все файлы kit/panel/ без лишнего; kit/worker зарезервирован, пуст; модуль ≤ 400 строк', () => {
  assert.deepEqual([...KIT].sort(), kitFiles.sort(), 'новый модуль kit — строка в KIT (tools/build.mjs)');
  // Пустой каталог git не хранит: kit/worker либо отсутствует, либо пуст.
  assert.deepEqual(
    readdirSync(new URL('kit/', rootDir)).includes('worker') ? readdirSync(new URL('kit/worker/', rootDir)) : [],
    [],
  );
  for (const file of KIT) {
    const lines = readFileSync(new URL(file, rootDir), 'utf8').split('\n').length;
    assert.ok(lines <= 400, `${file}: ${lines} строк`);
  }
});

test('kit: модули грузятся в Node без DOM и window', async () => {
  for (const file of KIT) {
    await import(new URL(file, rootDir));
  }
});

test('build: импорты из externals срезаются, имена — одной деструктуризацией; алиасы, default и конфликты — ошибка', () => {
  const ext = { externals: { '../kit/panel/c.js': '__kit', '../kit/panel/q.js': '__kit' } };
  const a = {
    file: 'views/a.js',
    source: "import {\n  Outlet,\n  Component,\n} from '../../kit/panel/c.js';\nexport class A extends Component {}\n",
  };
  const b = {
    file: 'app.js',
    source:
      "import { Component } from '../kit/panel/c.js';\nimport { createStore } from '../kit/panel/q.js';\nconst s = 1;\n",
  };
  assert.equal(
    bundleModules([a, b], ext),
    'const { Component, Outlet, createStore } = __kit;\n\n/* ==== panel/views/a.js ==== */\nclass A extends Component {}\n\n/* ==== panel/app.js ==== */\nconst s = 1;\n',
  );
  const one = (source) => bundleModules([{ file: 'app.js', source }], ext);
  assert.throws(() => one("import { Component as C } from '../kit/panel/c.js';\n"), /алиас 'Component as C'/);
  assert.throws(() => one("import Component from '../kit/panel/c.js';\n"), /только \{ имена \}/);
  assert.throws(() => one("import * as k from '../kit/panel/c.js';\n"), /только \{ имена \}/);
  assert.throws(() => one("import { x } from '../kit/panel/other.js';\n"), /нет в MODULES/);
  // Деструктуризацию TOP_DECL не видит — без предрегистрации имя kit и верхнего уровня панели дало бы SyntaxError.
  assert.throws(
    () => bundleModules([a, { file: 'core/x.js', source: 'function Outlet() {}\n' }], ext),
    /core\/x\.js: Outlet уже объявлен в \.\.\/kit\/panel\/c\.js/,
  );
  assert.throws(
    () => bundleModules([{ file: 'core/x.js', source: 'const Component = 1;\n' }, a], ext),
    /Component уже объявлен/,
  );
  assert.throws(
    () =>
      bundleModules([a, { file: 'app.js', source: "import { Outlet } from '../kit/panel/q.js';\nconst k = 1;\n" }], {
        externals: { '../kit/panel/c.js': '__kit', '../kit/panel/q.js': '__other' },
      }),
    /Outlet уже объявлен/,
  );
});

test('build: bundleKit — своя область __kit, вендор деструктуризацией в начале, дубль имён и неизвестный export — ошибки', () => {
  const ext = { 'panel/vendor/v/index.js': '__vendor_v' };
  const code = bundleKit(
    [
      { file: 'kit/panel/a.js', source: 'export function a() {}\nexport const B = 1;\n' },
      {
        file: 'kit/panel/q.js',
        source: "import { V } from '../../panel/vendor/v/index.js';\nexport class Q extends V {}\n",
      },
    ],
    ext,
  );
  assert.equal(
    code,
    'const __kit = (() => {\nconst { V } = __vendor_v;\n\n/* ==== kit/panel/a.js ==== */\nfunction a() {}\nconst B = 1;\n\n/* ==== kit/panel/q.js ==== */\nclass Q extends V {}\n\nreturn { a, B, Q };\n})();\n',
  );
  assert.throws(
    () =>
      bundleKit(
        [
          { file: 'kit/panel/a.js', source: 'export function a() {}\n' },
          { file: 'kit/panel/b.js', source: 'const a = 1;\n' },
        ],
        ext,
      ),
    /a уже объявлен в kit\/panel\/a\.js/,
  );
  assert.throws(
    () => bundleKit([{ file: 'kit/panel/a.js', source: 'const a = 1;\nexport { a };\n' }], ext),
    /export\/import не в форме/,
  );
  assert.throws(
    () =>
      bundleKit([{ file: 'kit/panel/a.js', source: "import { V as W } from '../../panel/vendor/v/index.js';\n" }], ext),
    /алиас/,
  );
  assert.throws(
    () => bundleKit([{ file: 'kit/panel/a.js', source: "import { x } from '../../panel/core/dom.js';\n" }], ext),
    /нет в MODULES/,
    'kit не импортирует плагин',
  );
});

test('build: в странице kit — отдельная область: внутренние имена kit панели не видны, вендор не торчит наружу', () => {
  const script = build()['sidebar.html'].match(/<script type="module">\n([\s\S]*)\n<\/script>/)[1];
  const marker = 'router.mount(() => layout.show(router.current));';
  const kit = new Function(`${script.slice(0, script.indexOf(marker))}\nreturn __kit;`)();
  assert.deepEqual(
    Object.keys(kit).sort(),
    [
      'Component',
      'Outlet',
      'connectDevtools',
      'connectQueryDevtools',
      'createLogger',
      'createQueryKit',
      'createStore',
      'isSerializable',
      'report',
      'retryByCode',
    ].sort(),
  );
  const s = kit.createStore({ n: 1 }, { name: 't' });
  s.set({ n: 2 });
  assert.equal(s.get().n, 2);
  const probe = new Function(
    `${script.slice(0, script.indexOf(marker))}\nreturn [typeof lossless, typeof QueryClient, typeof compact, typeof resultReader];`,
  )();
  assert.deepEqual(probe, ['undefined', 'undefined', 'undefined', 'undefined'], 'имена kit и вендора — не глобальные');
});
