// Собирает самодостаточные страницы панели: panel/sidebar.html из index.html + стили (STYLES) + i18n.js + модули.
// Не-desktop клиенты Orca (телефон, browser fallback) получают только текст entry в документе с CSP без 'self'
// (ADR 0011, дополнение ORC-21), поэтому CSS (один <style> со слоями @layer), JS (все модули в одном
// <script type="module">) и каталоги переводов (locales/*.json) инлайнятся; каждый файл — блок с баннером.
// Вендоры (panel/vendor/) — отдельным путём bundleVendor, каждый в своей области видимости; kit/ — своя область __kit
// (bundleKit), панель и kit получают чужие имена одной деструктуризацией (ADR 0014 п. 7).
// Запуск: node tools/build.mjs. Результат не в git (ADR 0011, ORC-32): в коммит он попадает только в релизном (tools/release.mjs).
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUESTS } from '../worker/protocol.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const panel = path.join(root, 'panel');
const read = (f) => readFileSync(path.join(panel, f), 'utf8');
const readRoot = (f) => readFileSync(path.join(root, f), 'utf8');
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
  'core/queries.js',
  'core/conn.js',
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
  'views/issue-row.js',
  'views/issues.js',
  'views/tag-dist.js',
  'views/issue-graph.js',
  'views/issue.js',
  'views/actions.js',
  'layouts/legacy-view.js',
  'layouts/header.js',
  'shell.js',
  'layouts/sidebar.js',
  'layouts/tab.js',
  'app.js',
];

// Вендоры (ADR 0014 п. 7): пакеты под panel/<dir>/, каждый — в своей области видимости, наружу один объект экспортов
// `__vendor_<name>`. Страница: вендоры → i18n.js → MODULES. Обновление пакета — node tools/vendor.mjs.
export const VENDORS = [{ name: 'query-core', dir: 'vendor/query-core', entry: 'index.js' }];

// kit (ADR 0014 п. 7): универсальное ядро панелей Orca-плагинов, пути от корня репо; зависимости раньше зависимых.
// Страница: вендоры → kit → i18n.js → MODULES. Модуль kit без строки здесь build не принимает (тест).
export const KIT = [
  'kit/panel/report.js',
  'kit/panel/store.js',
  'kit/panel/component.js',
  'kit/panel/logger.js',
  'kit/panel/devtools.js',
  'kit/panel/query.js',
];

const KIT_VAR = '__kit';
const vendorVar = (v) => `__vendor_${v.name.replace(/\W/g, '_')}`;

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
const IMPORT = /^import\b([^;]*?)\bfrom\s+'([^']+)';[ \t]*\r?\n/gm;
const EXPORT = /^export (?=(?:async function|function|const|let|class)\b)/gm;
const TOP_DECL = /^(?:async function|function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;
const EXPORT_NAME = /^export (?:async function|function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;

/** Заголовок блока исходника в собранной странице: по нему видно, откуда кусок и где его править. */
export const banner = (file) => `/* ==== ${file.startsWith('kit/') ? file : `panel/${file}`} ==== */`;

/**
 * Модули → один код: каждый модуль — блок под баннером, исходное форматирование сохранено; `import` срезаются (все
 * модули в общей области видимости, имена не должны повторяться), `export` — тоже. Импорты из `externals`
 * ({ путь модуля → имя переменной области }: kit для панели, вендор для kit) срезаются, а их имена одной
 * деструктуризацией `const { … } = <область>;` ставятся в начало кода; эти имена регистрируются в `declared` до
 * модулей, поэтому столкновение с именем верхнего уровня — ошибка сборки, а не SyntaxError в странице.
 * Ошибка: импорт модуля вне списка, алиас/default/namespace в импорте из externals, дубль имени верхнего уровня.
 * @param {{ file: string, source: string }[]} modules в порядке склейки
 * @param {{ externals?: Record<string, string> }} [opts]
 */
export function bundleModules(modules, { externals = {} } = {}) {
  const known = new Set(modules.map((m) => path.posix.normalize(m.file)));
  const declared = new Map();
  const outer = new Map();
  for (const { file, source } of modules) {
    for (const [, clause, spec] of source.matchAll(IMPORT)) {
      const target = path.posix.join(path.posix.dirname(file), spec);
      if (!Object.hasOwn(externals, target)) {
        if (!known.has(target) && target !== 'i18n.js') {
          throw new Error(`${file}: импорт '${spec}' — модуля нет в MODULES (tools/build.mjs)`);
        }
        continue;
      }
      const list = clause.match(/^\s*\{([^}]*)\}\s*$/);
      if (!list) {
        throw new Error(`${file}: импорт '${spec}' — только { имена }: без default и namespace`);
      }
      for (const [from, to] of specifiers(list[1])) {
        if (from !== to) {
          throw new Error(`${file}: алиас '${from} as ${to}' в импорте '${spec}' не поддержан — только { имена }`);
        }
        if (declared.has(from) && declared.get(from) !== target) {
          throw new Error(`${file}: ${from} уже объявлен в ${declared.get(from)} — импорт '${spec}' конфликтует`);
        }
        declared.set(from, target);
        outer.set(externals[target], [...(outer.get(externals[target]) ?? []), from]);
      }
    }
  }
  const parts = modules.map(({ file, source }) => {
    const code = source.replace(IMPORT, '').replace(EXPORT, '');
    for (const [, name] of code.matchAll(TOP_DECL)) {
      if (declared.has(name)) {
        throw new Error(`${file}: ${name} уже объявлен в ${declared.get(name)} — модули делят одну область видимости`);
      }
      declared.set(name, file);
    }
    return `${banner(file)}\n${code.trim()}`;
  });
  const heads = [...outer].map(([area, names]) => `const { ${[...new Set(names)].sort().join(', ')} } = ${area};`);
  return `${[...heads, ...parts].join('\n\n')}\n`;
}

/**
 * kit → `const __kit = (() => { …модули…; return { экспорты }; })();`: своя область видимости (дубль имени внутри kit —
 * ошибка), вендор приходит деструктуризацией в начале области. Экспорты — только формы `export function|const|class`.
 * @param {{ file: string, source: string }[]} modules модули KIT с путями от корня репо
 * @param {Record<string, string>} externals вендоры: путь entry от корня репо → имя переменной
 */
export function bundleKit(modules, externals) {
  const body = bundleModules(modules, { externals });
  if (/^(?:export|import)\b/m.test(body)) {
    throw new Error(
      'kit: export/import не в форме, которую понимает build (export function|const|class, import { … })',
    );
  }
  const names = modules.flatMap(({ source }) => [...source.matchAll(EXPORT_NAME)].map((m) => m[1]));
  return `const ${KIT_VAR} = (() => {\n${body}\nreturn { ${names.join(', ')} };\n})();\n`;
}

const V_IMPORT = /^import \{([^}]*)\} from "([^"]+)";[ \t]*\r?\n/gm;
const V_EXPORT = /^export \{([^}]*)\};[ \t]*(?:\r?\n|$)/gm;
const V_LEFTOVER = /^(?:import|export)\b/m;
const SOURCE_MAP = /^\/\/# sourceMappingURL=.*$/gm;
const NODE_ENV = /\bprocess\.env\.NODE_ENV\b/g;

/** `a, b as c` → [['a', 'a'], ['b', 'c']] (исходное имя, имя на другой стороне). */
const specifiers = (list) =>
  list
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [from, to = from] = s.split(/\s+as\s+/);
      return [from, to];
    });

const escapeRe = (s) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');

/**
 * Вендор → `const __vendor_<name> = (() => { … return <экспорты entry>; })();`. Каждый файл пакета — функция-модуль
 * (`const __m_<файл> = (() => { const { импорты } = __m_<другой>; …код; return { экспорты }; })();`) в порядке графа
 * импортов, поэтому одноимённые `getDefaultState` и `isServer` разных файлов не пересекаются и наружу не видны. Понимает
 * только форму ESM из build/modern: `import { a, b as c } from "./x.js";` и `export { a, b as c };` — остальное ошибка.
 * `process.env.NODE_ENV` → `"production"`, комментарий sourceMappingURL срезан, исходное форматирование сохранено.
 * @param {{ name: string, dir: string, entry: string }} vendor запись VENDORS
 * @param {{ file: string, source: string }[]} files все .js пакета (posix-пути от каталога вендора)
 * @param {string} license текст LICENSE: MIT требует нотис в копиях, поэтому едет комментарием в страницу
 */
export function bundleVendor({ name, dir, entry }, files, license) {
  const varOf = (file) => `__m_${file.replace(/\.js$/, '').replace(/\W/g, '_')}`;
  const mods = new Map();
  for (const { file, source } of files) {
    const where = `${dir}/${file}`;
    const imports = [...source.matchAll(V_IMPORT)].map((m) => ({
      names: specifiers(m[1]),
      target: path.posix.join(path.posix.dirname(file), m[2]),
    }));
    const exports = [...source.matchAll(V_EXPORT)].flatMap((m) => specifiers(m[1]));
    const code = source
      .replace(V_IMPORT, '')
      .replace(V_EXPORT, '')
      .replace(SOURCE_MAP, '')
      .replace(NODE_ENV, '"production"')
      .trim();
    if (V_LEFTOVER.test(code)) {
      throw new Error(
        `${where}: import/export не в форме { a, b as c } — поддержите её в bundleVendor (tools/build.mjs)`,
      );
    }
    if (/\bprocess\.env\b/.test(code)) {
      throw new Error(`${where}: process.env кроме NODE_ENV — в браузере его нет`);
    }
    // Деструктуризация импорта — снимок значения, переприсваиваемый экспорт устарел бы молча (n++, n = 1 в функции…).
    // Поэтому экспортом допускаются только неизменяемые объявления; реэкспорт импортированного имени — тоже.
    for (const [local] of exports) {
      const name = escapeRe(local);
      const declared = new RegExp(
        `^(?:(?:async )?function\\*? |const |class )${name}\\b|^var ${name} = (?:class\\b|(?:async )?function\\b|\\{)`,
        'm',
      );
      if (!imports.some(({ names }) => names.some(([, to]) => to === local)) && !declared.test(code)) {
        throw new Error(
          `${where}: экспорт ${local} — не const/function/class/var X = class|function|{: деструктуризация импорта потеряет живую связь`,
        );
      }
    }
    mods.set(file, { imports, exports, code });
  }
  if (!mods.has(entry)) {
    throw new Error(`${dir}/${entry}: entry вендора ${name} не найден`);
  }

  const order = [];
  const state = new Map();
  const visit = (file, chain) => {
    if (state.get(file) === 'done') {
      return;
    }
    if (state.get(file) === 'open') {
      throw new Error(
        `${dir}: цикл импортов ${[...chain, file].join(' → ')} — вендор в функциях-модулях его не держит`,
      );
    }
    state.set(file, 'open');
    for (const { target } of mods.get(file).imports) {
      if (!mods.has(target)) {
        throw new Error(`${dir}/${file}: импорт ${target} — файла нет в вендоре`);
      }
      visit(target, [...chain, file]);
    }
    state.set(file, 'done');
    order.push(file);
  };
  visit(entry, []);
  const unreachable = [...mods.keys()].filter((f) => !state.has(f));
  if (unreachable.length) {
    throw new Error(`${dir}: ${unreachable.join(', ')} не достижимы из ${entry} — лишние файлы, пересоберите вендор`);
  }

  const blocks = order.map((file) => {
    const { imports, exports, code } = mods.get(file);
    const head = imports.map(({ names, target }) => {
      const have = new Set(mods.get(target).exports.map(([, outer]) => outer));
      for (const [outer] of names) {
        if (!have.has(outer)) {
          throw new Error(`${dir}/${file}: ${target} не экспортирует ${outer}`);
        }
      }
      const list = names.map(([outer, local]) => (outer === local ? outer : `${outer}: ${local}`));
      return `const { ${list.join(', ')} } = ${varOf(target)};`;
    });
    const tail = exports.length
      ? [`return { ${exports.map(([local, outer]) => (local === outer ? local : `${outer}: ${local}`)).join(', ')} };`]
      : [];
    return `${banner(`${dir}/${file}`)}\nconst ${varOf(file)} = (() => {\n${[...head, code, ...tail].join('\n')}\n})();`;
  });
  if (license.includes('*/')) {
    throw new Error(`${dir}/LICENSE: «*/» оборвёт комментарий`);
  }
  const v = vendorVar({ name });
  return `${banner(`${dir}/LICENSE`)}\n/*\n${license.trim()}\n*/\nconst ${v} = (() => {\n${blocks.join('\n\n')}\n\nreturn ${varOf(entry)};\n})();\n`;
}

/** Все файлы вендора: .js (posix-пути от его каталога) и LICENSE. */
export function readVendor({ dir }) {
  const list = (rel = '') =>
    readdirSync(path.join(panel, dir, rel), { withFileTypes: true }).flatMap((e) => {
      const p = path.posix.join(rel, e.name);
      return e.isDirectory() ? list(p) : e.name.endsWith('.js') ? [p] : [];
    });
  return { files: list().map((file) => ({ file, source: read(`${dir}/${file}`) })), license: read(`${dir}/LICENSE`) };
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
 * при `vendor` и `kit` — их код самым первым (вендоры, затем kit), и экранировать закрывающие теги, которые оборвали бы инлайн-блок.
 */
export function prepareAssets(css, js, requests = REQUESTS, i18n, vendor = '', kit = '') {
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
  const head = [vendor, kit].filter(Boolean).join('\n');
  if (head) {
    code = `${head}\n${code}`;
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
        `<head>\n    <!-- Сгенерировано tools/build.mjs из ${src}, стилей (STYLES), вендоров (VENDORS), kit (KIT), i18n.js, locales/*.json и модулей панели (MODULES). Не редактировать. -->`,
    );
}

/** Собранные страницы { 'sidebar.html': html } без записи на диск. */
export function build() {
  const modules = MODULES.map((file) => ({ file, source: read(file) }));
  const sources = Object.fromEntries(listCss().map((f) => [f, read(f)]));
  const vendor = VENDORS.map((v) => {
    const { files, license } = readVendor(v);
    return bundleVendor(v, files, license);
  }).join('\n');
  const kit = bundleKit(
    KIT.map((file) => ({ file, source: readRoot(file) })),
    Object.fromEntries(VENDORS.map((v) => [`panel/${v.dir}/${v.entry}`, vendorVar(v)])),
  );
  const fromKit = Object.fromEntries(KIT.map((file) => [path.posix.relative('panel', file), KIT_VAR]));
  const { css, js } = prepareAssets(
    bundleStyles(STYLES, sources),
    bundleModules(modules, { externals: fromKit }),
    REQUESTS,
    { js: read('i18n.js'), catalogs: readCatalogs() },
    vendor,
    kit,
  );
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
