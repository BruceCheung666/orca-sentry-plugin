// Собирает самодостаточные страницы панели: panel/sidebar.html из index.html + style.css + i18n.js + модулей панели.
// Web-клиент Orca (телефон) грузит фрейм одним sandboxed-документом без доступа к соседним файлам,
// поэтому CSS, JS (все модули в одном <script type="module">) и каталоги переводов (locales/*.json) инлайнятся.
// Запуск после правки исходников панели: node tools/build.mjs (ADR 0011)
import { readFileSync, writeFileSync } from 'node:fs';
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
  'views/issues.js',
  'views/issue.js',
  'views/actions.js',
  'shell.js',
  'layouts/tab.js',
  'app.js',
];

// Исходник → результат: сайдбар и полноэкранный таб (custom editor) — один код модулей, разная раскладка (ADR 0012).
export const PAGES = [
  ['index.html', 'sidebar.html'],
  ['tab.html', 'tab-built.html'],
];

const LINK_TAG = /<link rel="stylesheet" href="style\.css"\s*\/?>/;
const CATALOGS = /\/\*@catalogs\*\/[\s\S]*?\/\*@end\*\//;
const SCRIPT_TAG = /<script type="module" src="app\.js"><\/script>/;
const PROTOCOL = /\/\*@protocol\*\/[\s\S]*?\/\*@end\*\//;
const IMPORT = /^import\b[^;]*?\bfrom\s+'([^']+)';[ \t]*\r?\n/gm;
const EXPORT = /^export (?=(?:async function|function|const|let|class)\b)/gm;
const TOP_DECL = /^(?:async function|function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;

/**
 * Модули панели → один код: `import` срезаются (все модули в общей области видимости, имена не должны
 * повторяться), `export` — тоже. Ошибка: импорт модуля вне списка, дубль имени верхнего уровня.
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
    return code.trim();
  });
  return `${parts.join('\n\n')}\n`;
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
      .replace(CATALOGS, () => `/*@catalogs*/ ${JSON.stringify(i18n.catalogs)} /*@end*/`)
      .replace(EXPORT, '');
    code = `${head}\n${code}`;
  }
  return {
    css: css.replace(/<\/style/gi, '<\\/style'),
    js: code.replace(/<\/script/gi, '<\\/script'),
  };
}

export function inlinePage(html, css, js, src) {
  if (!LINK_TAG.test(html) || !SCRIPT_TAG.test(html)) {
    throw new Error(`${src}: нет ожидаемых тегов style.css / app.js`);
  }
  return html
    .replace(LINK_TAG, () => `<style>\n${css}\n</style>`)
    .replace(SCRIPT_TAG, () => `<script type="module">\n${js}\n</script>`)
    .replace(
      '<head>',
      () =>
        `<head>\n    <!-- Сгенерировано tools/build.mjs из ${src}, style.css, i18n.js, locales/*.json и модулей панели (MODULES). Не редактировать. -->`,
    );
}

/** Собранные страницы { 'sidebar.html': html } без записи на диск. */
export function build() {
  const modules = MODULES.map((file) => ({ file, source: read(file) }));
  const { css, js } = prepareAssets(read('style.css'), bundleModules(modules), REQUESTS, {
    js: read('i18n.js'),
    catalogs: readCatalogs(),
  });
  return Object.fromEntries(
    PAGES.map(([src, out]) => {
      return [out, inlinePage(read(src), css, js, src)];
    }),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [out, html] of Object.entries(build())) {
    writeFileSync(path.join(panel, out), html);
    console.log(`panel/${out}: ${(Buffer.byteLength(html) / 1024).toFixed(0)} KB`);
  }
}
