import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MODULES, STYLES } from '../tools/build.mjs';

const panelDir = new URL('../panel/', import.meta.url);
const read = (file) => readFileSync(new URL(file, panelDir), 'utf8');

// Classes that JS builds from a string (`lvl-${level}`, `st-${status}`): the full name is not in string literals.
const BUILT_BY_STRING = new Set([
  'lvl-fatal',
  'lvl-error',
  'lvl-warning',
  'lvl-info',
  'st-unresolved',
  'st-resolved',
  'st-ignored',
]);

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const LITERAL = /(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
const SELECTOR_CALL = /(?:\$\$?|querySelector(?:All)?|closest|matches)\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;

/** Tokens of string and template literals (split on spaces) + `.name` from selectors in $()/querySelector()/closest(). */
function usedNames(js, out = new Set()) {
  for (const [, , sel] of js.matchAll(SELECTOR_CALL)) {
    for (const [, name] of sel.matchAll(/\.([A-Za-z_][\w-]*)/g)) {
      out.add(name);
    }
  }
  for (const [, , body] of js.matchAll(LITERAL)) {
    let text = body;
    for (const [expr, inner] of body.matchAll(/\$\{([^{}]*)\}/g)) {
      usedNames(inner, out);
      text = text.replace(expr, ' ');
    }
    for (const token of text.split(/\s+/)) {
      out.add(token);
    }
  }
  return out;
}

function cssClasses() {
  const classes = new Set();
  for (const [, file] of STYLES) {
    for (const [, prelude] of read(file)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .matchAll(/([^{}]+)\{/g)) {
      if (!prelude.trim().startsWith('@')) {
        for (const [, name] of prelude.matchAll(/\.([A-Za-z_][\w-]*)/g)) {
          classes.add(name);
        }
      }
    }
  }
  return classes;
}

test('styles: every CSS class is in module string literals or HTML class="…" (no dead classes)', () => {
  const used = new Set();
  for (const file of MODULES) {
    usedNames(stripComments(read(file)), used);
  }
  for (const file of ['index.html', 'tab.html']) {
    for (const [, list] of read(file).matchAll(/class="([^"]*)"/g)) {
      for (const name of list.split(/\s+/)) {
        used.add(name);
      }
    }
  }
  const dead = [...cssClasses()].filter((name) => !BUILT_BY_STRING.has(name) && !used.has(name));
  assert.deepEqual(dead, [], `dead classes in CSS (not in panel/**/*.js literals or HTML):${dead.join(', ')}`);
});

test('styles: the "class built from a string" exceptions are still in CSS and really are built by a template', () => {
  const classes = cssClasses();
  const js = MODULES.map((f) => read(f)).join('\n');
  for (const name of BUILT_BY_STRING) {
    assert.ok(classes.has(name), `.${name} from BUILT_BY_STRING is no longer in CSS — remove the exception`);
  }
  for (const prefix of ['lvl-', 'st-']) {
    assert.ok(js.includes(`${prefix}\${`), `template ${prefix}\${…} in panel modules`);
  }
});
