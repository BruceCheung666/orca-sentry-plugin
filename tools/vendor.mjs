// Обновляет вендор панели: node tools/vendor.mjs query-core <версия>.
// `npm pack` в .tmp/vendor/ → panel/vendor/<имя>/ (ESM из build/modern с сохранением путей, LICENSE, VERSION).
// Повторный запуск на той же версии не даёт диффа. Пакет не становится зависимостью: package.json не трогаем.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Имя вендора (каталог в panel/vendor/) → npm-пакет. Новый вендор — строка здесь и в VENDORS (tools/build.mjs). */
export const PACKAGES = { 'query-core': '@tanstack/query-core' };

const listFiles = (dir, rel = '') =>
  readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const p = path.posix.join(rel, e.name);
    return e.isDirectory() ? listFiles(dir, p) : [p];
  });

/** Скачивает и копирует пакет; `panel/vendor/<name>/` заменяется только после успешной сборки результата в .tmp. */
export function vendor(name, version) {
  if (!Object.hasOwn(PACKAGES, name)) {
    throw new Error(`неизвестный вендор '${name}' — известные: ${Object.keys(PACKAGES).join(', ')}`);
  }
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
    throw new Error(`версия '${version}' — нужна точная, вида 5.108.8`);
  }
  const work = path.join(root, '.tmp', 'vendor', `${name}-${version}`);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const [{ filename, integrity }] = JSON.parse(
    execFileSync(
      'npm',
      [
        'pack',
        `${PACKAGES[name]}@${version}`,
        '--pack-destination',
        work,
        '--json',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
      ],
      { cwd: work, encoding: 'utf8' },
    ),
  );
  const unpacked = path.join(work, 'unpacked');
  mkdirSync(unpacked);
  execFileSync('tar', ['-xzf', path.join(work, filename), '-C', unpacked]);

  const pkg = path.join(unpacked, 'package');
  const src = path.join(pkg, 'build', 'modern');
  for (const need of [src, path.join(pkg, 'LICENSE'), path.join(pkg, 'package.json')]) {
    if (!existsSync(need)) {
      throw new Error(`в пакете нет ${path.relative(unpacked, need)} — раскладка изменилась, вендор не тронут`);
    }
  }
  const out = path.join(work, 'out');
  mkdirSync(out);
  const files = listFiles(src).filter((rel) => rel.endsWith('.js'));
  for (const rel of files) {
    mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
    cpSync(path.join(src, rel), path.join(out, rel));
  }
  cpSync(path.join(pkg, 'LICENSE'), path.join(out, 'LICENSE'));
  const manifest = JSON.parse(readFileSync(path.join(pkg, 'package.json'), 'utf8'));
  writeFileSync(path.join(out, 'VERSION'), `${manifest.version}\n`);

  const target = path.join(root, 'panel', 'vendor', name);
  rmSync(target, { recursive: true, force: true });
  cpSync(out, target, { recursive: true });
  return { target, files, integrity };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [name, version] = process.argv.slice(2);
  try {
    const { target, files, integrity } = vendor(name, version);
    console.log(`${path.relative(root, target)}: ${files.length} файлов, версия ${version}, integrity ${integrity}`);
  } catch (e) {
    console.error(`${e.message}\nиспользование: node tools/vendor.mjs <${Object.keys(PACKAGES).join('|')}> <версия>`);
    process.exit(1);
  }
}
