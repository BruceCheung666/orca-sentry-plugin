// Границы kit (ADR 0014 п. 1, 8): kit не импортирует плагин, вендор — только через kit/panel/query.js, наследование в
// один уровень, никакой разметки строкой, никакого window.orca.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { KIT, VENDORS } from '../tools/build.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(path.join(root, f), 'utf8');
const stripComments = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{}(),])\/\/.*$/gm, '$1');

/** Все .js под каталогом (пути от корня репо), без указанных подкаталогов. */
const listJs = (dir, skip = []) =>
  readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    if (skip.includes(rel)) {
      return [];
    }
    return e.isDirectory() ? listJs(rel, skip) : /\.m?js$/.test(e.name) ? [rel] : [];
  });

const kitFiles = listJs('kit');
const panelFiles = listJs('panel', ['panel/vendor']);
const VENDOR_ENTRIES = VENDORS.map((v) => `panel/${v.dir}/${v.entry}`);
const specs = (code) => [
  ...code.matchAll(/\b(?:import|export)\b[^;'"`]*?\bfrom\s+['"]([^'"]+)['"]|\bimport\s+['"]([^'"]+)['"]/g),
];

test('kit не импортирует плагин: каждый import разрешается в kit/** или в entry из VENDORS', () => {
  assert.ok(kitFiles.length >= KIT.length);
  for (const file of kitFiles) {
    const code = stripComments(read(file));
    assert.doesNotMatch(code, /\bimport\s*\(|\brequire\s*\(/, `${file}: динамический import/require`);
    for (const m of specs(code)) {
      const spec = m[1] ?? m[2];
      assert.ok(spec.startsWith('.'), `${file}: '${spec}' — только относительные импорты`);
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
      assert.ok(
        target.startsWith('kit/') || VENDOR_ENTRIES.includes(target),
        `${file}: импорт '${spec}' ведёт в плагин (${target}); kit импортирует только kit/** и entry вендора`,
      );
    }
  }
});

test('вендор импортируется только из kit/panel/query.js — ни из остального kit, ни из panel/, ни из worker/', () => {
  const importers = [];
  for (const file of [...kitFiles, ...panelFiles, ...listJs('worker'), ...listJs('tools')]) {
    const hit = specs(stripComments(read(file))).some((m) => /(^|\/)vendor\//.test(m[1] ?? m[2]));
    if (hit) {
      importers.push(file);
    }
  }
  assert.deepEqual(importers, ['kit/panel/query.js']);
});

test('kit: noUndeclaredVariables чист — имена плагина, всплывающие в склейке, kit видеть не должен', (t) => {
  const biome = path.join(root, 'node_modules/.bin/biome');
  if (!existsSync(biome)) {
    t.skip('нет node_modules (bun install)');
    return;
  }
  const r = spawnSync(biome, ['lint', '--only=correctness/noUndeclaredVariables', 'kit'], {
    cwd: root,
    encoding: 'utf8',
  });
  const out = `${r.stdout}${r.stderr}`;
  assert.equal(r.status, 0, out);
  const checked = Number(/Checked (\d+) files?/.exec(out)?.[1]);
  assert.ok(checked >= KIT.length, `линтер увидел файлы kit (biome.jsonc: kit/**): ${out}`);
});

test('наследование в один уровень: extends — только Component (и Error) в panel/** и kit/**', () => {
  for (const file of [...kitFiles, ...panelFiles]) {
    for (const m of stripComments(read(file)).matchAll(/\bclass\s+([\w$]+)\s+extends\s+([\w$.]+)/g)) {
      assert.ok(['Component', 'Error'].includes(m[2]), `${file}: class ${m[1]} extends ${m[2]} — только от Component`);
    }
  }
});

test('в kit нет innerHTML/outerHTML/insertAdjacentHTML и обращений к window.orca', () => {
  for (const file of kitFiles) {
    const code = stripComments(read(file));
    assert.doesNotMatch(code, /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/, `${file}: разметка строкой`);
    assert.doesNotMatch(code, /\borca\b/, `${file}: kit не знает об Orca — запрос и события приходят в фабрики`);
    assert.doesNotMatch(code, /\blocalStorage\b/, `${file}: в srcdoc с непрозрачным origin localStorage бросает`);
  }
});
