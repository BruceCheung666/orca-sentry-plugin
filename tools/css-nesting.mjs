// Expands CSS nesting (`&`) into flat declarations and compares specificity and order before/after an edit.
// No dependencies: a mini-parser for the panel styles (ADR 0011, "CSS rules"). Run:
//   node tools/css-nesting.mjs [git-ref]   — STYLES files in the working tree against the same set at ref (HEAD by default).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MAX_DEPTH = 3;

function skipString(css, i) {
  const quote = css[i];
  let j = i + 1;
  while (j < css.length && css[j] !== quote) {
    j += css[j] === '\\' ? 2 : 1;
  }
  return j;
}

/** Tree: { type: 'rule'|'at'|'decl', … }. Brackets and strings inside a prelude/value do not break parsing. */
export function parse(source) {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, '');
  let pos = 0;

  function block() {
    const nodes = [];
    while (pos < css.length) {
      while (/\s/.test(css[pos] ?? '')) {
        pos++;
      }
      if (pos >= css.length) {
        break;
      }
      if (css[pos] === '}') {
        pos++;
        return nodes;
      }
      let depth = 0;
      const start = pos;
      let end = '';
      while (pos < css.length) {
        const ch = css[pos];
        if (ch === '"' || ch === "'") {
          pos = skipString(css, pos);
        } else if (ch === '(' || ch === '[') {
          depth++;
        } else if (ch === ')' || ch === ']') {
          depth--;
        } else if (depth === 0 && (ch === '{' || ch === ';' || ch === '}')) {
          end = ch;
          break;
        }
        pos++;
      }
      const text = css.slice(start, pos).trim();
      if (end === '{') {
        pos++;
        const children = block();
        nodes.push({ type: text.startsWith('@') ? 'at' : 'rule', prelude: text, children });
      } else {
        if (end === ';') {
          pos++;
        }
        if (text) {
          const colon = text.indexOf(':');
          const value = text.slice(colon + 1).trim();
          nodes.push({
            type: 'decl',
            prop: text.slice(0, colon).trim(),
            value: value.replace(/\s*!important$/, ''),
            important: /!important$/.test(value),
          });
        }
      }
    }
    return nodes;
  }

  return block();
}

function splitTop(text, sep = ',') {
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      i = skipString(text, i);
    } else if (ch === '(' || ch === '[') {
      depth++;
    } else if (ch === ')' || ch === ']') {
      depth--;
    } else if (ch === sep && depth === 0) {
      parts.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  parts.push(text.slice(from).trim());
  return parts.filter(Boolean);
}

export const normalizeSelector = (sel) =>
  sel
    .replace(/\s+/g, ' ')
    .replace(/\s*([>+~,])\s*/g, '$1')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim();

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** Specificity [id, class, type] of a complex selector per CSS Selectors 4 (`:is/:not/:has` — the maximum of the arguments, `:where` — 0). */
export function specificity(selector) {
  let total = [0, 0, 0];
  let i = 0;
  const s = selector;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '#') {
      total = add(total, [1, 0, 0]);
      i += 1 + (/^[\w-]+/.exec(s.slice(i + 1))?.[0].length ?? 0);
    } else if (ch === '.') {
      total = add(total, [0, 1, 0]);
      i += 1 + (/^[\w-]+/.exec(s.slice(i + 1))?.[0].length ?? 0);
    } else if (ch === '[') {
      total = add(total, [0, 1, 0]);
      i = s.indexOf(']', i) + 1;
    } else if (ch === ':') {
      const pseudoEl = s[i + 1] === ':';
      const name = /^[\w-]+/.exec(s.slice(i + (pseudoEl ? 2 : 1)))?.[0] ?? '';
      i += (pseudoEl ? 2 : 1) + name.length;
      let args = null;
      if (s[i] === '(') {
        let depth = 0;
        const from = i;
        for (; i < s.length; i++) {
          depth += s[i] === '(' ? 1 : s[i] === ')' ? -1 : 0;
          if (depth === 0) {
            break;
          }
        }
        args = s.slice(from + 1, i);
        i++;
      }
      if (pseudoEl) {
        total = add(total, [0, 0, 1]);
      } else if (name === 'where') {
        // 0
      } else if (['is', 'not', 'has', 'matches'].includes(name) && args !== null) {
        const best = splitTop(args).map(specificity).sort(cmp).pop() ?? [0, 0, 0];
        total = add(total, best);
      } else {
        total = add(total, [0, 1, 0]);
      }
    } else if (/[A-Za-z_]/.test(ch)) {
      total = add(total, [0, 0, 1]);
      i += /^[\w-]+/.exec(s.slice(i))[0].length;
    } else {
      i++;
    }
  }
  return total;
}

/**
 * Flat entries `{ ctx, selector, spec, prop, value, important }` in declaration order + a list of nesting rule violations.
 * A nested `& x` resolves to the parent; a parent list becomes `:is(…)` (the entry is marked `viaIs`).
 */
export function flatten(source) {
  const entries = [];
  const issues = [];

  function walk(nodes, parents, ctx, depth, inRule) {
    let sawNested = false;
    for (const node of nodes) {
      if (node.type === 'decl') {
        if (sawNested) {
          issues.push(`declaration '${node.prop}' after nested rules in '${parents?.join(', ')}'`);
        }
        if (inRule) {
          for (const selector of parents ?? []) {
            entries.push({
              ctx,
              selector,
              spec: specificity(selector),
              prop: node.prop,
              value: node.value,
              important: node.important,
              viaIs: /^:is\(/.test(selector),
            });
          }
        }
      } else if (node.type === 'at') {
        const name = node.prelude.split(/\s/)[0];
        if (name === '@keyframes') {
          walk(node.children, null, `${ctx}${ctx ? ' ' : ''}${node.prelude}`, depth, false);
        } else if (parents && node.children.some((n) => n.type === 'decl')) {
          sawNested = true;
          walk(node.children, parents, `${ctx}${ctx ? ' ' : ''}${node.prelude}`, depth, true);
        } else {
          sawNested = parents ? true : sawNested;
          walk(node.children, parents, `${ctx}${ctx ? ' ' : ''}${node.prelude}`, depth, false);
        }
      } else {
        const own = splitTop(node.prelude).map(normalizeSelector);
        if (inRule === false && parents === null) {
          // inside @keyframes: frame selectors as is
          walk(node.children, own, ctx, depth, true);
          continue;
        }
        if (parents && depth + 1 > MAX_DEPTH) {
          issues.push(`depth > ${MAX_DEPTH}: '${node.prelude}'`);
        }
        let resolved = own;
        if (parents) {
          sawNested = true;
          const parentRef = parents.length === 1 ? parents[0] : `:is(${parents.join(',')})`;
          if (parents.length > 1) {
            issues.push(`nested rule '${node.prelude}' under selector list '${parents.join(', ')}'`);
          }
          resolved = own.map((sel) => {
            if (/&[\w-]/.test(sel)) {
              issues.push(`&-name concatenation: '${sel}'`);
            }
            return normalizeSelector(sel.includes('&') ? sel.replaceAll('&', parentRef) : `${parentRef} ${sel}`);
          });
          if (own.some((sel) => !sel.startsWith('&'))) {
            issues.push(`nested selector without a leading '&': '${node.prelude}'`);
          }
        }
        walk(node.children, resolved, ctx, parents ? depth + 1 : 1, true);
      }
    }
  }

  walk(parse(source), undefined, '', 0, false);
  return { entries, issues };
}

/** Element type in the last compound selector (`.a > table.b` → `table`); two different types cannot match the same element. */
function subjectTag(selector) {
  let depth = 0;
  let from = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    depth += '(['.includes(ch) ? 1 : ')]'.includes(ch) ? -1 : 0;
    if (depth === 0 && ' >+~'.includes(ch)) {
      from = i + 1;
    }
  }
  return /^[A-Za-z][\w-]*/.exec(selector.slice(from))?.[0] ?? null;
}

const disjoint = (x, y) => {
  const [a, b] = [subjectTag(x.selector), subjectTag(y.selector)];
  return a !== null && b !== null && a !== b;
};

const key = (e) => `${e.layer ?? ''}|${e.ctx}|${e.selector}|${e.prop}|${e.value}|${e.important}`;
// A shorthand and a longhand of one family (margin/margin-top, border/border-color) override each other by order.
// A name prefix covers most cases; shorthands with a different prefix are in the map.
const FAMILY_OF = {
  top: 'inset',
  right: 'inset',
  bottom: 'inset',
  left: 'inset',
  'row-gap': 'gap',
  'column-gap': 'gap',
  'line-height': 'font',
  'line-clamp': 'line-clamp',
  '-webkit-line-clamp': 'line-clamp',
  place: 'align',
  align: 'align',
  justify: 'align',
};
export const family = (prop) => {
  if (FAMILY_OF[prop]) {
    return FAMILY_OF[prop];
  }
  const head = prop.startsWith('-') ? prop : prop.split('-')[0];
  return FAMILY_OF[head] ?? head;
};

/** Compare two entry sets: the same declarations on the same selectors, the same order among those of equal specificity. */
export function compare(before, after) {
  const result = { missing: [], extra: [], reordered: [] };
  const buckets = new Map();
  after.forEach((e, index) => {
    const k = key(e);
    (buckets.get(k) ?? buckets.set(k, []).get(k)).push(index);
  });
  const position = before.map((e) => buckets.get(key(e))?.shift());
  before.forEach((e, i) => {
    if (position[i] === undefined) {
      result.missing.push(e);
    }
  });
  const matched = new Set(position.filter((p) => p !== undefined));
  after.forEach((e, i) => {
    if (!matched.has(i)) {
      result.extra.push(e);
    }
  });
  const byFamily = new Map();
  before.forEach((e, i) => {
    if (position[i] !== undefined && !e.ctx.startsWith('@keyframes')) {
      const f = `${e.layer}|${family(e.prop)}`;
      (byFamily.get(f) ?? byFamily.set(f, []).get(f)).push(i);
    }
  });
  for (const indexes of byFamily.values()) {
    for (let a = 0; a < indexes.length; a++) {
      for (let b = a + 1; b < indexes.length; b++) {
        const x = before[indexes[a]];
        const y = before[indexes[b]];
        if (
          cmp(x.spec, y.spec) === 0 &&
          key(x) !== key(y) &&
          !disjoint(x, y) &&
          position[indexes[a]] > position[indexes[b]]
        ) {
          result.reordered.push([x, y]);
        }
      }
    }
  }
  return result;
}

const show = (e) => `${e.ctx ? `${e.ctx} ` : ''}${e.selector} { ${e.prop}: ${e.value} }  (${e.spec.join(',')})`;

async function main() {
  const { STYLES } = await import('./build.mjs');
  const ref = process.argv[2] ?? 'HEAD';
  const root = fileURLToPath(new URL('../', import.meta.url));
  const collect = (read) => {
    const entries = [];
    const issues = [];
    for (const [layer, file] of STYLES) {
      const flat = flatten(read(`panel/${file}`));
      entries.push(...flat.entries.map((e) => ({ ...e, layer })));
      issues.push(...flat.issues.map((m) => `${file}: ${m}`));
    }
    return { entries, issues };
  };
  const before = collect((f) => execFileSync('git', ['show', `${ref}:${f}`], { cwd: root, encoding: 'utf8' }));
  const after = collect((f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
  const diff = compare(before.entries, after.entries);
  const selectors = (list) => new Set(list.map((e) => `${e.layer}|${e.ctx}|${e.selector}`)).size;
  console.log(`before (${ref}): ${before.entries.length} declarations, ${selectors(before.entries)} selectors`);
  console.log(`after: ${after.entries.length} declarations, ${selectors(after.entries)} selectors`);
  console.log(
    `missing after: ${diff.missing.length}; new: ${diff.extra.length}; order swaps: ${diff.reordered.length}`,
  );
  for (const e of diff.missing) {
    console.log(`  - ${show(e)}`);
  }
  for (const e of diff.extra) {
    console.log(`  + ${show(e)}${e.viaIs ? '  [:is()]' : ''}`);
  }
  for (const [x, y] of diff.reordered) {
    console.log(`  order: ${show(x)}  ⇄  ${show(y)}`);
  }
  for (const issue of after.issues) {
    console.log(`  rule: ${issue}`);
  }
  process.exitCode = diff.missing.length || diff.extra.length || diff.reordered.length || after.issues.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
