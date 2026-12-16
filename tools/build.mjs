// Собирает самодостаточные страницы панели: panel/sidebar.html из index.html + style.css + app.js.
// Web-клиент Orca (телефон) грузит фрейм одним sandboxed-документом без доступа к соседним файлам,
// поэтому CSS и JS инлайнятся. Запуск после правки исходников панели: node tools/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUESTS } from '../worker/protocol.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const panel = path.join(root, 'panel');
const read = (f) => readFileSync(path.join(panel, f), 'utf8');

// Исходник → результат; таб (tab.html → tab-built.html) добавится сюда же.
export const PAGES = [['index.html', 'sidebar.html']];

const LINK_TAG = /<link rel="stylesheet" href="style\.css"\s*\/?>/;
const SCRIPT_TAG = /<script type="module" src="app\.js"><\/script>/;
const PROTOCOL = /\/\*@protocol\*\/[\s\S]*?\/\*@end\*\//;

/** Подставить протокол в app.js и экранировать закрывающие теги, которые оборвали бы инлайн-блок. */
export function prepareAssets(css, js, requests = REQUESTS) {
  if (!PROTOCOL.test(js)) {
    throw new Error('app.js: нет плейсхолдера /*@protocol*/ … /*@end*/');
  }
  return {
    css: css.replace(/<\/style/gi, '<\\/style'),
    js: js
      .replace(PROTOCOL, () => `/*@protocol*/ ${JSON.stringify(requests)} /*@end*/`)
      .replace(/<\/script/gi, '<\\/script'),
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
      () => `<head>\n    <!-- Сгенерировано tools/build.mjs из ${src}, style.css и app.js. Не редактировать. -->`,
    );
}

/** Собранные страницы { 'sidebar.html': html } без записи на диск. */
export function build() {
  const { css, js } = prepareAssets(read('style.css'), read('app.js'));
  return Object.fromEntries(PAGES.map(([src, out]) => [out, inlinePage(read(src), css, js, src)]));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [out, html] of Object.entries(build())) {
    writeFileSync(path.join(panel, out), html);
    console.log(`panel/${out}: ${(Buffer.byteLength(html) / 1024).toFixed(0)} KB`);
  }
}
