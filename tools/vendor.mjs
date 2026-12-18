// Updates a panel vendor: node tools/vendor.mjs query-core <version>.
// `npm pack` in .tmp/vendor/ → panel/vendor/<name>/ (ESM from build/modern with paths preserved, LICENSE, VERSION).
// Re-running on the same version produces no diff. The package does not become a dependency: package.json is untouched.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Vendor name (directory in panel/vendor/) → npm package. A new vendor is a line here and in VENDORS (tools/build.mjs). */
export const PACKAGES = { 'query-core': '@tanstack/query-core' };

const listFiles = (dir, rel = '') =>
  readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const p = path.posix.join(rel, e.name);
    return e.isDirectory() ? listFiles(dir, p) : [p];
  });

/** Downloads and copies the package; `panel/vendor/<name>/` is replaced only after the result is successfully assembled in .tmp. */
export function vendor(name, version) {
  if (!Object.hasOwn(PACKAGES, name)) {
    throw new Error(`unknown vendor '${name}' — known: ${Object.keys(PACKAGES).join(', ')}`);
  }
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
    throw new Error(`version '${version}' — exact version required, like 5.108.8`);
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
      throw new Error(`the package has no ${path.relative(unpacked, need)} — layout changed, vendor left untouched`);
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
    console.log(`${path.relative(root, target)}: ${files.length} files, version ${version}, integrity ${integrity}`);
  } catch (e) {
    console.error(`${e.message}\nusage: node tools/vendor.mjs <${Object.keys(PACKAGES).join('|')}> <version>`);
    process.exit(1);
  }
}
