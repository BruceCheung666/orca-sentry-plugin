// Собирает самодостаточные страницы панели: panel/sidebar.html из index.html + стили (STYLES) + i18n.js + модули.
// Не-desktop клиенты Orca (телефон, browser fallback) получают только текст entry в документе с CSP без 'self'
// (ADR 0011, дополнение ORC-21), поэтому CSS (один <style> со слоями @layer), JS (все модули в одном
// <script type="module">) и каталоги переводов (locales/*.json) инлайнятся; каждый файл — блок с баннером.
// Запуск после правки исходников панели: node tools/build.mjs; проверка свежести без записи: --check (гейт).
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUESTS } from '../worker/protocol.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const panel = path.join(root, 'panel');
const read = (f) => readFileSync(path.join(panel, f), 'utf8');
export const LANGS = ['en', 'ru'];

/** locales/<lang>.json → { en: {…}, ru: {…} } (вложенные объекты как в файлах). */
export const readCatalogs = () =>
  Object.fromEntries(LANGS.map((l) => [l, JSON.parse(readFileSync(path.join(root, 'locales', `${l}.json`), 'utf8'))]));

// Модули панели в порядке склейки (ADR 0011): зависимости раньше зависимых, вход (app.js) — последним. Порядок важен
// только для кода верхнего уровня (const-инициализаторы); функции между модулями видны независимо от порядка.
// i18n.js идёт перед ними всегда (prepareAssets). Новый модуль без строки здесь build не принимает.
export const MODULES = [
  'core/dom.js',
  'core/errors.js',
  'core/overlays.js',
  'core/transport.js',
  'core/external.js',
  'core/theme.js',
  'core/router.js',
  'core/state.js',
  'core/format.js',
  'core/scopes.js',
  'views/connections.js',
  'views/notify-bar.js',
  'views/frame-open.js',
  'views/crumbs.js',
  'views/issue-sections.js',
  'views/event-head.js',
  'views/issues.js',
  'views/tag-dist.js',
  'views/issue-graph.js',
  'views/issue.js',
  'views/actions.js',
  'shell.js',
  'layouts/tab.js',
  'app.js',
];

// Каскадные слои панели в порядке приоритета (ADR 0011): позже объявленный слой перекрывает ранний независимо от
// специфичности селектора. theme — только цвета, tokens — размеры и шрифты, base — сброс, шапка, анимации,
// overlays — тосты/диалоги/меню, views — общие компоненты и экраны (компонент живёт в одном слое с теми, кого
// перекрывает по специфичности), layout — раскладка таба.
export const LAYERS = ['theme', 'tokens', 'base', 'overlays', 'views', 'layout'];

// Стили в порядке склейки: [слой, файл]. Внутри слоя порядок файлов = порядок правил. Файл — без @layer-обёртки, её
// ставит build. Новый экран — файл views/<имя>.css рядом с модулем и строка здесь; .css без строки build не принимает.
export const STYLES = [
  ['theme', 'styles/theme.css'],
  ['tokens', 'styles/tokens.css'],
  ['base', 'styles/base.css'],
  ['overlays', 'styles/overlays.css'],
  ['views', 'styles/components.css'],
  ['views', 'views/connections.css'],
  ['views', 'views/issues.css'],
  ['views', 'views/notify-bar.css'],
  ['views', 'views/issue.css'],
  ['views', 'views/issue-sections.css'],
  ['views', 'views/crumbs.css'],
  ['views', 'views/event-head.css'],
  ['views', 'views/tag-dist.css'],
  ['views', 'views/issue-graph.css'],
  ['layout', 'layouts/tab.css'],
];

// Исходник → результат: сайдбар и полноэкранный таб (custom editor) — один код модулей, разная раскладка (ADR 0012).
export const PAGES = [
  ['index.html', 'sidebar.html'],
  ['tab.html', 'tab-built.html'],
];

const LINK_TAG = /<link rel="stylesheet" href="app\.css"\s*\/?>/;
const CATALOGS = /\/\*@catalogs\*\/[\s\S]*?\/\*@end\*\//;
const SCRIPT_TAG = /<script type="module" src="app\.js"><\/script>/;
const PROTOCOL = /\/\*@protocol\*\/[\s\S]*?\/\*@end\*\//;
const IMPORT = /^import\b[^;]*?\bfrom\s+'([^']+)';[ \t]*\r?\n/gm;
const EXPORT = /^export (?=(?:async function|function|const|let|class)\b)/gm;
const TOP_DECL = /^(?:async function|function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;

/** Заголовок блока исходника в собранной странице: по нему видно, откуда кусок и где его править. */
export const banner = (file) => `/* ==== panel/${file} ==== */`;

/**
 * Модули панели → один код: каждый модуль — блок под баннером, исходное форматирование сохранено; `import`
 * срезаются (все модули в общей области видимости, имена не должны повторяться), `export` — тоже. Ошибка: импорт
 * модуля вне списка, дубль имени верхнего уровня.
 * @param {{ file: string, source: string }[]} modules в порядке склейки
 */
export function bundleModules(modules) {
  const known = new Set(modules.map((m) => path.posix.normalize(m.file)));
  const declared = new Map();
  const parts = modules.map(({ file, source }) => {
    for (const [, spec] of source.matchAll(IMPORT)) {
      const target = path.posix.join(path.posix.dirname(file), spec);
      if (!known.has(target) && target !== 'i18n.js') {
        throw new Error(`${file}: импорт '${spec}' — модуля нет в MODULES (tools/build.mjs)`);
      }
    }
    const code = source.replace(IMPORT, '').replace(EXPORT, '');
    for (const [, name] of code.matchAll(TOP_DECL)) {
      if (declared.has(name)) {
        throw new Error(`${file}: ${name} уже объявлен в ${declared.get(name)} — модули делят одну область видимости`);
      }
      declared.set(name, file);
    }
    return `${banner(file)}\n${code.trim()}`;
  });
  return `${parts.join('\n\n')}\n`;
}

/** Все .css под panel/ (posix-пути относительно panel/). */
export function listCss(dir = panel, rel = '') {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const p = path.posix.join(rel, e.name);
    return e.isDirectory() ? listCss(dir, p) : e.name.endsWith('.css') ? [p] : [];
  });
}

/**
 * Стили → один CSS: первой строкой порядок слоёв, затем каждый файл в своём `@layer`. Ошибка: неизвестный слой,
 * дубль файла, .css на диске без записи в STYLES, запись без файла.
 * @param {[string, string][]} styles пары [слой, файл]
 * @param {Record<string, string>} sources файл → текст (всё, что лежит на диске)
 */
export function bundleStyles(styles, sources, layers = LAYERS) {
  const seen = new Set();
  for (const [layer, file] of styles) {
    if (!layers.includes(layer)) {
      throw new Error(`${file}: слой '${layer}' не объявлен в LAYERS (tools/build.mjs)`);
    }
    if (seen.has(file)) {
      throw new Error(`${file}: дважды в STYLES — файл лежит ровно в одном слое`);
    }
    seen.add(file);
    if (!Object.hasOwn(sources, file)) {
      throw new Error(`${file}: запись STYLES без файла`);
    }
  }
  const orphan = Object.keys(sources).filter((f) => !seen.has(f));
  if (orphan.length) {
    throw new Error(`${orphan.join(', ')}: .css без записи в STYLES (tools/build.mjs)`);
  }
  const blocks = styles.map(([layer, file]) => `${banner(file)}\n@layer ${layer} {\n${sources[file].trim()}\n}`);
  return `@layer ${layers.join(', ')};\n\n${blocks.join('\n\n')}\n`;
}

/**
 * Подставить протокол в код модулей, при `i18n` — каталоги в i18n.js (без `export`) перед ним в тот же модуль,
 * и экранировать закрывающие теги, которые оборвали бы инлайн-блок.
 */
export function prepareAssets(css, js, requests = REQUESTS, i18n) {
  if (!PROTOCOL.test(js)) {
    throw new Error('модули панели: нет плейсхолдера /*@protocol*/ … /*@end*/ (core/transport.js)');
  }
  let code = js.replace(PROTOCOL, () => `/*@protocol*/ ${JSON.stringify(requests)} /*@end*/`);
  if (i18n) {
    if (!CATALOGS.test(i18n.js)) {
      throw new Error('i18n.js: нет плейсхолдера /*@catalogs*/ … /*@end*/');
    }
    const head = i18n.js
      .replace(CATALOGS, () => `/*@catalogs*/ ${JSON.stringify(i18n.catalogs, null, 2)} /*@end*/`)
      .replace(EXPORT, '');
    code = `${banner('i18n.js')}\n${head.trim()}\n\n${code}`;
  }
  return {
    css: css.replace(/<\/style/gi, '<\\/style'),
    js: code.replace(/<\/script/gi, '<\\/script'),
  };
}

export function inlinePage(html, css, js, src) {
  if (!LINK_TAG.test(html) || !SCRIPT_TAG.test(html)) {
    throw new Error(`${src}: нет ожидаемых тегов app.css / app.js`);
  }
  return html
    .replace(LINK_TAG, () => `<style>\n${css}\n</style>`)
    .replace(SCRIPT_TAG, () => `<script type="module">\n${js}\n</script>`)
    .replace(
      '<head>',
      () =>
        `<head>\n    <!-- Сгенерировано tools/build.mjs из ${src}, стилей (STYLES), i18n.js, locales/*.json и модулей панели (MODULES). Не редактировать. -->`,
    );
}

/** Собранные страницы { 'sidebar.html': html } без записи на диск. */
export function build() {
  const modules = MODULES.map((file) => ({ file, source: read(file) }));
  const sources = Object.fromEntries(listCss().map((f) => [f, read(f)]));
  const { css, js } = prepareAssets(bundleStyles(STYLES, sources), bundleModules(modules), REQUESTS, {
    js: read('i18n.js'),
    catalogs: readCatalogs(),
  });
  return Object.fromEntries(
    PAGES.map(([src, out]) => {
      return [out, inlinePage(read(src), css, js, src)];
    }),
  );
}

/** Собранные файлы, которые на диске отличаются от свежей сборки (или отсутствуют). */
export function staleOutputs(pages = build(), readOut = (out) => readFileSync(path.join(panel, out), 'utf8')) {
  return Object.entries(pages)
    .filter(([out, html]) => {
      try {
        return readOut(out) !== html;
      } catch {
        return true;
      }
    })
    .map(([out]) => `panel/${out}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pages = build();
  if (process.argv.includes('--check')) {
    const stale = staleOutputs(pages);
    if (stale.length) {
      console.error(`${stale.join(', ')}: сборка устарела — node tools/build.mjs`);
      process.exit(1);
    }
    console.log('panel: сборка свежая');
  } else {
    for (const [out, html] of Object.entries(pages)) {
      writeFileSync(path.join(panel, out), html);
      console.log(`panel/${out}: ${(Buffer.byteLength(html) / 1024).toFixed(0)} KB`);
    }
  }
}
