// Собирает самодостаточные страницы панели: panel/sidebar.html из index.html + style.css + i18n.js + app.js.
// Web-клиент Orca (телефон) грузит фрейм одним sandboxed-документом без доступа к соседним файлам,
// поэтому CSS, JS и каталоги переводов (locales/*.json) инлайнятся. Запуск после правки исходников панели: node tools/build.mjs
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

// Исходник → результат; таб (tab.html → tab-built.html) добавится сюда же.
export const PAGES = [['index.html', 'sidebar.html']];

const LINK_TAG = /<link rel="stylesheet" href="style\.css"\s*\/?>/;
const I18N_TAG = /[ \t]*<script type="module" src="i18n\.js"><\/script>\r?\n?/;
const CATALOGS = /\/\*@catalogs\*\/[\s\S]*?\/\*@end\*\//;
const SCRIPT_TAG = /<script type="module" src="app\.js"><\/script>/;
const PROTOCOL = /\/\*@protocol\*\/[\s\S]*?\/\*@end\*\//;

/**
 * Подставить протокол в app.js, при `i18n` — каталоги в i18n.js (без `export`) перед app.js в тот же модуль,
 * и экранировать закрывающие теги, которые оборвали бы инлайн-блок.
 */
export function prepareAssets(css, js, requests = REQUESTS, i18n) {
  if (!PROTOCOL.test(js)) {
    throw new Error('app.js: нет плейсхолдера /*@protocol*/ … /*@end*/');
  }
  let code = js.replace(PROTOCOL, () => `/*@protocol*/ ${JSON.stringify(requests)} /*@end*/`);
  if (i18n) {
    if (!CATALOGS.test(i18n.js)) {
      throw new Error('i18n.js: нет плейсхолдера /*@catalogs*/ … /*@end*/');
    }
    const head = i18n.js
      .replace(CATALOGS, () => `/*@catalogs*/ ${JSON.stringify(i18n.catalogs)} /*@end*/`)
      .replace(/^export (?=const|function|let|class)/gm, '');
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
    .replace(I18N_TAG, '')
    .replace(LINK_TAG, () => `<style>\n${css}\n</style>`)
    .replace(SCRIPT_TAG, () => `<script type="module">\n${js}\n</script>`)
    .replace(
      '<head>',
      () =>
        `<head>\n    <!-- Сгенерировано tools/build.mjs из ${src}, style.css, i18n.js, locales/*.json и app.js. Не редактировать. -->`,
    );
}

/** Собранные страницы { 'sidebar.html': html } без записи на диск. */
export function build() {
  const { css, js } = prepareAssets(read('style.css'), read('app.js'), REQUESTS, {
    js: read('i18n.js'),
    catalogs: readCatalogs(),
  });
  return Object.fromEntries(
    PAGES.map(([src, out]) => {
      const html = read(src);
      if (!I18N_TAG.test(html)) {
        throw new Error(`${src}: нет <script type="module" src="i18n.js"> перед app.js`);
      }
      return [out, inlinePage(html, css, js, src)];
    }),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [out, html] of Object.entries(build())) {
    writeFileSync(path.join(panel, out), html);
    console.log(`panel/${out}: ${(Buffer.byteLength(html) / 1024).toFixed(0)} KB`);
  }
}
