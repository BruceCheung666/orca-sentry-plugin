// Views do not search the document (ADR 0014 item 8): in panel/views and panel/layouts nodes are found via the component's this.$ or
// via ctx; the page slots are found once by the layout (createOutlets in shell.js — outside the check).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const panelDir = new URL('../panel/', import.meta.url);
const SCOPES = ['views', 'layouts'];

// Explicit exceptions: file → code fragments the check skips.
const ALLOWED = {
  // The drawer backdrop is a tab page element outside the slots: the layout attaches a click to it once at startup.
  'layouts/tab.js': ["this.doc.getElementById('drawer-backdrop')"],
};

const LOOKUP = '(?:querySelector(?:All)?|getElementById|getElementsBy\\w+)';
const RULES = [
  [new RegExp(`\\bdocument\\s*\\.\\s*${LOOKUP}`), 'search via document'],
  [new RegExp(`\\bdoc\\s*\\.\\s*${LOOKUP}`), 'search via the layout doc'],
  [/(^|[^.\w$])\$\$?\(/m, '$/$$ without this.'],
  [/['"`]#(?:main|refresh-btn)\b/, 'slot or header button id in a literal'],
];

const stripComments = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{}])\/\/.*$/gm, '$1');

/** Violations in the module text: [rule, code line]. */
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

test('views and layouts do not look up nodes via the document: only this.$ / ctx; exceptions are an explicit short list', () => {
  assert.ok(files.length > 10, 'views/ and layouts/ are scanned');
  for (const file of files) {
    const found = violations(file, readFileSync(new URL(file, panelDir), 'utf8'));
    assert.deepEqual(found, [], `panel/${file}: document lookup — ${JSON.stringify(found)}`);
  }
  const exceptions = Object.values(ALLOWED).flat();
  assert.ok(exceptions.length <= 3, 'the exceptions list is short');
  for (const [file, pieces] of Object.entries(ALLOWED)) {
    const source = readFileSync(new URL(file, panelDir), 'utf8');
    for (const piece of pieces) {
      assert.ok(source.includes(piece), `panel/${file}: the exception "${piece}" is stale — remove it from ALLOWED`);
    }
  }
});

test('views-scope: the rules catch document.querySelector, getElementById, bare $, #main and #refresh-btn; legitimate code passes', () => {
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
    assert.ok(violations('views/x.js', `${line}\n`).length > 0, `not caught: ${line}`);
  }
  const good = [
    "this.$('.x')",
    "view.$$('.x')",
    "head.querySelector('.event-head-full')",
    "document.createElementNS(NS, 'svg')",
    'document.activeElement',
    "document.execCommand('copy')",
    'document.body.append(ta)',
    "// document.querySelector('.x') in a comment",
    "/* $('.x') */",
    "const url = 'https://sentry.io';",
  ];
  for (const line of good) {
    assert.deepEqual(violations('views/x.js', `${line}\n`), [], `false positive: ${line}`);
  }
  assert.deepEqual(violations('layouts/tab.js', "this.doc.getElementById('drawer-backdrop')?.x();\n"), []);
  assert.ok(
    violations('layouts/tab.js', "this.doc.getElementById('other')\n").length > 0,
    'the exception matches the exact text',
  );
});
