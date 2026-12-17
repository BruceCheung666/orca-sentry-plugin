import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { STYLES } from '../tools/build.mjs';
import { compare, family, flatten, specificity } from '../tools/css-nesting.mjs';

const sel = (css) => flatten(css).entries.map((e) => `${e.ctx ? `${e.ctx} ` : ''}${e.selector}|${e.prop}`);

test('css-nesting: специфичность по Selectors 4', () => {
  assert.deepEqual(specificity('.a .b:hover'), [0, 3, 0]);
  assert.deepEqual(specificity('body.compact.drawer-open #side'), [1, 2, 1]);
  assert.deepEqual(specificity('.btn:hover:not(:disabled)'), [0, 3, 0]);
  assert.deepEqual(specificity('.issue::before'), [0, 1, 1]);
  assert.deepEqual(specificity(":is(.a,#b) .c[x='1']"), [1, 2, 0]);
  assert.deepEqual(specificity(':where(.a) b'), [0, 0, 1]);
});

test('css-nesting: вложенность разворачивается в тот же плоский селектор и порядок', () => {
  const nested = `.a { color: red; &:hover { color: blue } & .b { margin: 0; &.c { margin: 1px } }
    @media (min-width: 1px) { padding: 0 } &[x='1'] > i, & + .a { top: 0 } }`;
  assert.deepEqual(sel(nested), [
    '.a|color',
    '.a:hover|color',
    '.a .b|margin',
    '.a .b.c|margin',
    '@media (min-width: 1px) .a|padding',
    ".a[x='1']>i|top",
    '.a+.a|top',
  ]);
});

test('css-nesting: список в родителе даёт :is(), нарушения правил вложенности перечислены', () => {
  const issues = (css) => flatten(css).issues;
  const [row] = flatten('.a, #b { & .c { color: red } }').entries;
  assert.equal(row.selector, ':is(.a,#b) .c');
  assert.deepEqual(row.spec, [1, 1, 0]);
  assert.equal(issues('.a, .b { & .c { color: red } }').length, 1);
  assert.equal(issues('.a { &-x { color: red } }').length >= 1, true);
  assert.equal(issues('.a { .b { color: red } }').length, 1);
  assert.equal(issues('.a { div & { color: red } }').length, 1, "'&' не в начале селектора");
  assert.deepEqual(issues('.a { & div, &:hover { color: red } }'), []);
  assert.equal(issues('.a { & .b { color: red; & .c { color: red; & .d { top: 0 } } } }').length, 1);
  assert.equal(issues('.a { & .b { top: 0 } color: red }').length, 1);
  assert.deepEqual(issues('.a { color: red; & .b { top: 0 } @media (x) { & .c { top: 0 } } }'), []);
});

test('css-nesting: compare ловит потерю декларации, смену селектора и перестановку равных по специфичности', () => {
  const entries = (css) => flatten(css).entries.map((e) => ({ ...e, layer: 'views' }));
  const flat = entries('.a .b { color: red } .a:hover { color: blue } .x i { top: 0 } .y b { top: 1px }');
  const same = entries('.a { & .b { color: red } &:hover { color: blue } } .x i { top: 0 } .y b { top: 1px }');
  assert.deepEqual(compare(flat, same), { missing: [], extra: [], reordered: [] });

  const swapped = entries('.a:hover { color: blue } .a .b { color: red }');
  assert.equal(compare(flat.slice(0, 2), swapped).reordered.length, 1);
  // разные типы элементов на одном месте не пересекаются — перестановка безвредна
  const disjoint = entries('.y b { top: 1px } .x i { top: 0 }');
  assert.equal(compare(flat.slice(2), disjoint).reordered.length, 0);

  // сокращённое свойство с другим префиксом: inset ↔ top
  const insetFirst = entries('.m { inset: 0 } .m { top: 1px }');
  const insetSwapped = entries('.m { top: 1px } .m { inset: 0 }');
  assert.equal(compare(insetFirst, insetSwapped).reordered.length, 1);
  assert.deepEqual(
    [
      'top',
      'inset-block',
      'row-gap',
      'gap',
      'line-height',
      'font-size',
      'place-items',
      'justify-self',
      'align-items',
    ].map(family),
    ['inset', 'inset', 'gap', 'gap', 'font', 'font', 'align', 'align', 'align'],
  );
  assert.equal(family('-webkit-line-clamp'), family('line-clamp'));

  const viaIs = entries('.a, .b { & .c { color: red } }');
  const listed = entries('.a .c { color: red } .b .c { color: red }');
  const diff = compare(listed, viaIs);
  assert.equal(diff.missing.length, 2);
  assert.equal(diff.extra.length, 1);
});

test('css-nesting: файлы панели соблюдают правила вложенности (ADR 0011: глубина ≤ 3, без &-склейки и списков-родителей)', () => {
  const problems = [];
  for (const [, file] of STYLES) {
    const { issues } = flatten(readFileSync(new URL(`../panel/${file}`, import.meta.url), 'utf8'));
    problems.push(...issues.map((m) => `${file}: ${m}`));
  }
  assert.deepEqual(problems, []);
});
