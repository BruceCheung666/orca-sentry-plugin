// Кадр стектрейса → файл текущего workspace в редакторе Orca на строке (ORC-14, ADR 0013). Строку умеет только CLI
// `orca file open --line`; `editor.open` хоста открывает файл без позиции — он фолбэк.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { SentryError } from './errors.mjs';
import { REQUESTS } from './protocol.mjs';
import { resolveWorkspace } from './workspace.mjs';

const CLI_TIMEOUT_MS = 15_000;
// Путь кадра — недоверенные данные: длина и глубина ограничены, на каждый суффикс — один stat.
const MAX_PATH_LEN = 2048;
const MAX_SEGMENTS = 32;

/**
 * Путь кадра Sentry → сегменты относительного пути: схема и хост (`webpack://ns/`, `app:///`, `file://`, URL) срезаются
 * вместе с query/hash, затем `./`, `~/`, буква диска; `..` отсекает всё до себя — наружу из корня суффикс не уйдёт.
 */
export function pathSegments(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  let s = raw.trim();
  if (!s || s.length > MAX_PATH_LEN) {
    return null;
  }
  const url = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(.*)$/i.exec(s);
  if (url) {
    s = url[1].replace(/[?#].*$/, '');
    try {
      s = decodeURIComponent(s);
    } catch {}
  }
  if (s.includes('\0')) {
    return null;
  }
  s = s.replace(/\\/g, '/').replace(/^[a-z]:(?=\/)/i, '');
  const segs = s.split('/').filter((x) => x && x !== '.' && x !== '~');
  const rest = segs.slice(segs.lastIndexOf('..') + 1);
  return rest.length > 0 ? rest.slice(-MAX_SEGMENTS) : null;
}

// `com.example.Foo$Inner` + `Foo.java` → `com/example/Foo.java`: у JVM/Python пакет есть только в module.
function moduleSegments(module, filename) {
  const ext = typeof filename === 'string' ? path.extname(filename) : '';
  if (typeof module !== 'string' || !ext || !/^[\w$]+(\.[\w$]+)+$/.test(module)) {
    return null;
  }
  const parts = module.split('.');
  parts[parts.length - 1] = parts[parts.length - 1].replace(/\$.*$/, '');
  return parts[parts.length - 1] ? [...parts.slice(0, -1), `${parts[parts.length - 1]}${ext}`] : null;
}

/** Кандидаты от самого точного: absPath, filename, module (+ расширение filename). */
export function framePaths({ absPath, filename, module } = {}) {
  return [pathSegments(absPath), pathSegments(filename), moduleSegments(module, filename)].filter(Boolean);
}

const inside = (root, file) => file.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** Суффиксы всех кандидатов одной очередью от длинного к короткому: одноимённый файл не обгоняет точный путь. */
export function frameSuffixes(input) {
  const seen = new Set();
  const out = [];
  for (const segs of framePaths(input)) {
    for (let i = 0; i < segs.length; i++) {
      const suffix = segs.slice(i);
      const rel = suffix.join('/');
      if (!seen.has(rel)) {
        seen.add(rel);
        out.push(suffix);
      }
    }
  }
  // sort стабилен: при равной длине порядок absPath → filename → module сохраняется.
  return out.sort((a, b) => b.length - a.length);
}

/**
 * Первый существующий файл среди суффиксов, чей realpath внутри realpath корня (симлинк наружу пропускается).
 * Только stat/realpath: дерево не обходится, файлы не читаются. Корень недоступен — null.
 */
export async function findFrameFile(root, input) {
  const rootReal = await realpath(root).catch(() => null);
  if (!rootReal) {
    return null;
  }
  for (const suffix of frameSuffixes(input)) {
    const full = path.join(root, ...suffix);
    const st = await stat(full).catch(() => null);
    if (!st?.isFile()) {
      continue;
    }
    const real = await realpath(full).catch(() => null);
    if (real && inside(rootReal, real)) {
      return { rel: suffix.join('/'), full };
    }
  }
  return null;
}

/**
 * Кандидаты бинаря Orca CLI по порядку: `ORCA_CLI_COMMAND` / `ORCA_CLI_BIN_DIR` (Orca ставит их своим процессам),
 * `resourcesPath/bin`, от каталога `execPath` — `resources/bin` и `../bin` (как Git Control).
 */
export function orcaCliCandidates({
  env = process.env,
  platform = process.platform,
  resourcesPath = process.resourcesPath,
  execPath = process.execPath,
} = {}) {
  const exe = platform === 'win32' ? 'orca.exe' : 'orca';
  const execDir = execPath ? path.dirname(execPath) : null;
  return [
    env.ORCA_CLI_COMMAND,
    env.ORCA_CLI_BIN_DIR && path.join(env.ORCA_CLI_BIN_DIR, exe),
    resourcesPath && path.join(resourcesPath, 'bin', exe),
    execDir && path.join(execDir, 'resources', 'bin', exe),
    execDir && path.join(execDir, '..', 'bin', exe),
  ].filter(Boolean);
}

/** Первый абсолютный существующий кандидат; `.cmd`/`.bat` без shell не запустить — пропускаются. Нет — null. */
export function orcaCliBin({ exists = existsSync, ...where } = {}) {
  return (
    orcaCliCandidates(where).find(
      (p) => typeof p === 'string' && path.isAbsolute(p) && !/\.(cmd|bat)$/i.test(p) && exists(p),
    ) ?? null
  );
}

// Массив аргументов без shell: путь кадра не интерпретируется оболочкой.
const runCli = (bin, args) =>
  new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: CLI_TIMEOUT_MS, windowsHide: true, shell: false }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout)),
    );
  });

const posInt = (v) => (Number.isInteger(v) && v > 0 ? v : null);

export function cliArgs(file, worktree, line, column) {
  return [
    'file',
    'open',
    file,
    '--worktree',
    `path:${worktree}`,
    ...(line ? ['--line', String(line)] : []),
    ...(line && column ? ['--column', String(column)] : []),
    '--focus',
    '--json',
  ];
}

/**
 * frame.open { connectionId?, filename?, absPath?, module?, lineNo?, colNo? } → `{ opened: true, path, line }` |
 * `{ opened: false, reason: 'no_workspace' | 'not_found' }`. CLI не нашёлся или упал — `editor.open` без строки
 * (`line: null`). `deps` — для тестов: `bin`, `exec(bin, args) → stdout`.
 */
export async function openFrame(orca, input = {}, deps = {}) {
  let ws;
  try {
    ws = await resolveWorkspace(orca);
  } catch (e) {
    if (e?.errorCode === 'workspace_not_found') {
      return { opened: false, reason: 'no_workspace' };
    }
    throw e;
  }
  // Относительный или недоступный корень: суффиксы искались бы от cwd воркера.
  if (
    !path.isAbsolute(ws.path) ||
    !(await stat(ws.path).then(
      (s) => s.isDirectory(),
      () => false,
    ))
  ) {
    return { opened: false, reason: 'no_workspace' };
  }
  const hit = await findFrameFile(ws.path, input ?? {});
  if (!hit) {
    return { opened: false, reason: 'not_found' };
  }
  const line = posInt(input?.lineNo);
  const column = line ? posInt(input?.colNo) : null;
  const bin = 'bin' in deps ? deps.bin : orcaCliBin();
  if (bin) {
    try {
      const out = await (deps.exec ?? runCli)(bin, cliArgs(hit.full, ws.path, line, column));
      let res = null;
      try {
        res = JSON.parse(out);
      } catch {}
      if (!res?.ok) {
        throw new Error(res?.error?.message || 'no ok in CLI output');
      }
      return { opened: true, path: hit.rel, line };
    } catch (e) {
      orca.log(`frame.open: orca file open failed (${e?.message || e}); falling back to editor.open`);
    }
  }
  if (!orca.host.has?.('editor.open')) {
    throw new SentryError('This Orca version cannot open files', { errorCode: 'file_open_failed' });
  }
  try {
    await orca.host.call('editor.open', { workspaceId: ws.id, path: hit.rel });
  } catch (e) {
    throw new SentryError(`Orca could not open ${hit.rel}: ${e?.message || e}`, { errorCode: 'file_open_failed' });
  }
  return { opened: true, path: hit.rel, line: null };
}

export function registerFrame(orca, handle) {
  handle(REQUESTS.frameOpen, (input) => openFrame(orca, input ?? {}));
}
