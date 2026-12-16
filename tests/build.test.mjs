import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PAGES, build, inlinePage, prepareAssets } from '../tools/build.mjs';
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
