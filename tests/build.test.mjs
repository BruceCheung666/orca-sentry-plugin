import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { MODULES, PAGES, build, bundleModules, inlinePage, prepareAssets } from '../tools/build.mjs';
import { REQUESTS } from '../worker/protocol.mjs';

const HTML =
  '<html><head></head><body><link rel="stylesheet" href="style.css" /><script type="module" src="app.js"></script></body></html>';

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

test('build: страница самодостаточна — без внешних style.css/app.js, протокол подставлен', () => {
  const html = build()['sidebar.html'];
  assert.doesNotMatch(html, /href="style\.css"|src="app\.js"/);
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
    assert.ok(html.includes(`"connections":{"title":${JSON.stringify(catalogs.connections.title)}`), `${out}: ru`);
    assert.match(html, /"connections":\{"title":"Connections"/, `${out}: en`);
    assert.ok(html.indexOf('function pickLocale(') < html.indexOf('const REQ ='), `${out}: i18n.js раньше app.js`);
  }
});

const panelDir = new URL('../panel/', import.meta.url);
const listJs = (dir) => readdirSync(new URL(`${dir}/`, panelDir)).map((f) => `${dir}/${f}`);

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
  assert.equal(code, 'const a = () => b();\n\nfunction b() {}\nasync function c() {}\n');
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
