import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import {
  LAYERS,
  MODULES,
  PAGES,
  STYLES,
  banner,
  build,
  bundleModules,
  bundleStyles,
  inlinePage,
  listCss,
  prepareAssets,
  staleOutputs,
} from '../tools/build.mjs';
import { REQUESTS } from '../worker/protocol.mjs';

const HTML =
  '<html><head></head><body><link rel="stylesheet" href="app.css" /><script type="module" src="app.js"></script></body></html>';

test('build: закоммиченные страницы совпадают со свежей сборкой (повторный запуск ничего не меняет)', () => {
  const pages = build();
  assert.deepEqual(
    Object.keys(pages),
    PAGES.map(([, out]) => out),
  );
  for (const [out, html] of Object.entries(pages)) {
    assert.equal(
      readFileSync(new URL(`../panel/${out}`, import.meta.url), 'utf8'),
      html,
      `panel/${out} устарел — node tools/build.mjs`,
    );
  }
  assert.deepEqual(build(), pages, 'сборка детерминирована');
});

test('build --check: устаревший или отсутствующий собранный файл — в списке, свежий — нет', () => {
  const pages = { 'a.html': 'A', 'b.html': 'B', 'c.html': 'C' };
  const disk = { 'a.html': 'A', 'b.html': 'old' };
  const readOut = (out) => {
    if (!Object.hasOwn(disk, out)) {
      throw new Error('ENOENT');
    }
    return disk[out];
  };
  assert.deepEqual(staleOutputs(pages, readOut), ['panel/b.html', 'panel/c.html']);
  assert.deepEqual(staleOutputs(), [], 'закоммиченная сборка свежая');
});

test('build: каждый исходник — блок под своим баннером, в порядке STYLES, вендоров, i18n.js и MODULES', () => {
  for (const [out, html] of Object.entries(build())) {
    const order = [...html.matchAll(/^\/\* ==== panel\/(\S+) ==== \*\/$/gm)].map((m) => m[1]);
    const vendors = order.filter((f) => f.startsWith('vendor/'));
    assert.deepEqual(
      order.filter((f) => !f.startsWith('vendor/')),
      [...STYLES.map(([, f]) => f), 'i18n.js', ...MODULES],
      `${out}: баннеры`,
    );
    const vendorsAt = order.indexOf(vendors[0]);
    assert.deepEqual(
      order.slice(vendorsAt, vendorsAt + vendors.length),
      vendors,
      `${out}: вендоры идут подряд, перед i18n.js`,
    );
    assert.ok(order.indexOf('i18n.js') === vendorsAt + vendors.length, `${out}: i18n.js сразу за вендорами`);
  }
  assert.equal(banner('views/issues.js'), '/* ==== panel/views/issues.js ==== */');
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

test('build: порядок склейки — код верхнего уровня собранной страницы выполняется без ReferenceError/TDZ', () => {
  // Циклы между функциями экранов допустимы; const одного модуля, нужный другому при вычислении, — нет. Выполняем всё до
  // старта в app.js (там уже DOM): top-level const и function тела не трогают document/window.
  const script = build()['sidebar.html'].match(/<script type="module">\n([\s\S]*)\n<\/script>/)[1];
  const marker = 'router.mount(render);';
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
