// Kit boundaries (ADR 0014 items 1, 8): kit does not import the plugin, the vendor only via kit/panel/query.js, inheritance
// one level deep, no markup as strings, no window.orca.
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

/** All .js under a directory (paths from the repo root), without the given subdirectories. */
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

test('kit does not import the plugin: every import resolves into kit/** or an entry from VENDORS', () => {
  assert.ok(kitFiles.length >= KIT.length);
  for (const file of kitFiles) {
    const code = stripComments(read(file));
    assert.doesNotMatch(code, /\bimport\s*\(|\brequire\s*\(/, `${file}: dynamic import/require`);
    for (const m of specs(code)) {
      const spec = m[1] ?? m[2];
      assert.ok(spec.startsWith('.'), `${file}: '${spec}' — relative imports only`);
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
      assert.ok(
        target.startsWith('kit/') || VENDOR_ENTRIES.includes(target),
        `${file}: import '${spec}' leads into the plugin (${target}); kit imports only kit/** and the vendor entry`,
      );
    }
  }
});

test('the vendor is imported only from kit/panel/query.js — not from the rest of kit, nor panel/, nor worker/', () => {
  const importers = [];
  for (const file of [...kitFiles, ...panelFiles, ...listJs('worker'), ...listJs('tools')]) {
    const hit = specs(stripComments(read(file))).some((m) => /(^|\/)vendor\//.test(m[1] ?? m[2]));
    if (hit) {
      importers.push(file);
    }
  }
  assert.deepEqual(importers, ['kit/panel/query.js']);
});

test('kit: noUndeclaredVariables is clean — kit must not see plugin names that surface in the concatenated build', (t) => {
  const biome = path.join(root, 'node_modules/.bin/biome');
  if (!existsSync(biome)) {
    t.skip('no node_modules (bun install)');
    return;
  }
  const r = spawnSync(biome, ['lint', '--only=correctness/noUndeclaredVariables', 'kit'], {
    cwd: root,
    encoding: 'utf8',
  });
  const out = `${r.stdout}${r.stderr}`;
  assert.equal(r.status, 0, out);
  const checked = Number(/Checked (\d+) files?/.exec(out)?.[1]);
  assert.ok(checked >= KIT.length, `the linter saw the kit files (biome.jsonc: kit/**): ${out}`);
});

test('one-level inheritance: extends is only Component (and Error) in panel/** and kit/**', () => {
  for (const file of [...kitFiles, ...panelFiles]) {
    for (const m of stripComments(read(file)).matchAll(/\bclass\s+([\w$]+)\s+extends\s+([\w$.]+)/g)) {
      assert.ok(['Component', 'Error'].includes(m[2]), `${file}: class ${m[1]} extends ${m[2]} — only from Component`);
    }
  }
});

test('kit has no innerHTML/outerHTML/insertAdjacentHTML and no access to window.orca', () => {
  for (const file of kitFiles) {
    const code = stripComments(read(file));
    assert.doesNotMatch(code, /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/, `${file}: markup as a string`);
    assert.doesNotMatch(
      code,
      /\borca\b/,
      `${file}: kit does not know about Orca — the request and events are passed into the factories`,
    );
    assert.doesNotMatch(code, /\blocalStorage\b/, `${file}: localStorage throws in a srcdoc with an opaque origin`);
  }
});
