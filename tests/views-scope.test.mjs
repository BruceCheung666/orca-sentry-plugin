// Вьюхи не ищут по документу (ADR 0014 п. 8): в panel/views и panel/layouts узлы ищут через this.$ компонента или
// через ctx; слоты страницы находит один раз раскладка (createOutlets в shell.js — вне проверки).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const panelDir = new URL('../panel/', import.meta.url);
const SCOPES = ['views', 'layouts'];

// Явные исключения: файл → фрагменты кода, которые проверка пропускает.
const ALLOWED = {
  // Подложка drawer'а — элемент страницы таба вне слотов: раскладка вешает на него клик один раз при старте.
  'layouts/tab.js': ["this.doc.getElementById('drawer-backdrop')"],
};

const LOOKUP = '(?:querySelector(?:All)?|getElementById|getElementsBy\\w+)';
const RULES = [
  [new RegExp(`\\bdocument\\s*\\.\\s*${LOOKUP}`), 'поиск по document'],
  [new RegExp(`\\bdoc\\s*\\.\\s*${LOOKUP}`), 'поиск по doc раскладки'],
  [/(^|[^.\w$])\$\$?\(/m, '$/$$ без this.'],
  [/['"`]#(?:main|refresh-btn)\b/, 'id слота или кнопки шапки в литерале'],
];

const stripComments = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{}])\/\/.*$/gm, '$1');

/** Нарушения в тексте модуля: [правило, строка кода]. */
const violations = (file, source) => {
  const allowed = ALLOWED[file] ?? [];
  let code = stripComments(source);
  for (const piece of allowed) {
    code = code.split(piece).join('');
  }
  return code
    .split('\n')
    .flatMap((line) => RULES.filter(([re]) => re.test(line)).map(([, what]) => [what, line.trim()]));
};

const files = SCOPES.flatMap((dir) =>
  readdirSync(new URL(`${dir}/`, panelDir))
    .filter((f) => f.endsWith('.js'))
    .map((f) => `${dir}/${f}`),
);

test('вьюхи и раскладки не ищут узлы по документу: только this.$ / ctx; исключения — явный короткий список', () => {
  assert.ok(files.length > 10, 'сканируются views/ и layouts/');
  for (const file of files) {
    const found = violations(file, readFileSync(new URL(file, panelDir), 'utf8'));
    assert.deepEqual(found, [], `panel/${file}: поиск по документу — ${JSON.stringify(found)}`);
  }
  const exceptions = Object.values(ALLOWED).flat();
  assert.ok(exceptions.length <= 3, 'список исключений короткий');
  for (const [file, pieces] of Object.entries(ALLOWED)) {
    const source = readFileSync(new URL(file, panelDir), 'utf8');
    for (const piece of pieces) {
      assert.ok(source.includes(piece), `panel/${file}: исключение «${piece}» устарело — убрать из ALLOWED`);
    }
  }
});

test('views-scope: правила ловят document.querySelector, getElementById, bare $, #main и #refresh-btn; законное пропускают', () => {
  const bad = [
    "document.querySelector('.x')",
    "document.querySelectorAll('.x')",
    "document.getElementById('main')",
    "document.getElementsByClassName('x')",
    "this.doc.querySelector('.x')",
    "const el = $('.x');",
    "const els = $$('.x');",
    "root.append($('.x'))",
    "$('#main')",
    "'#refresh-btn'",
  ];
  for (const line of bad) {
    assert.ok(violations('views/x.js', `${line}\n`).length > 0, `не пойман: ${line}`);
  }
  const good = [
    "this.$('.x')",
    "view.$$('.x')",
    "head.querySelector('.event-head-full')",
    "document.createElementNS(NS, 'svg')",
    'document.activeElement',
    "document.execCommand('copy')",
    'document.body.append(ta)',
    "// document.querySelector('.x') в комментарии",
    "/* $('.x') */",
    "const url = 'https://sentry.io';",
  ];
  for (const line of good) {
    assert.deepEqual(violations('views/x.js', `${line}\n`), [], `ложное срабатывание: ${line}`);
  }
  assert.deepEqual(violations('layouts/tab.js', "this.doc.getElementById('drawer-backdrop')?.x();\n"), []);
  assert.ok(
    violations('layouts/tab.js', "this.doc.getElementById('other')\n").length > 0,
    'исключение — по точному тексту',
  );
});
