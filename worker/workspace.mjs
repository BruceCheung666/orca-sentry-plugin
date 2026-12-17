// Полноэкранный таб (ORC-6, ADR 0012): custom editor Orca открывается только файлом — воркер пишет маркер
// Sentry.sentry в корень текущего workspace (исключён из git) и открывает его как таб.
import { constants as FS } from 'node:fs';
import { appendFile, lstat, mkdir, open, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { SentryError } from './errors.mjs';
import { EVENTS, REQUESTS } from './protocol.mjs';

// Расширение строчными: телефонный клиент Orca матчит его регистрозависимо (pitfalls).
export const MARKER = 'Sentry.sentry';
const RETRY_MS = 400;

const idOrNull = (v) => (typeof v === 'string' && v ? v : null);

/** Маркер: `{ connectionId, issueId }` + перевод строки — формат заморожен тикетом ORC-6. */
export const markerContent = ({ connectionId = null, issueId = null } = {}) =>
  `${JSON.stringify({ connectionId: idOrNull(connectionId), issueId: idOrNull(issueId) })}\n`;

/**
 * Фокусный workspace Orca → { id, path }. `readContext().workspaceId` может не совпасть с id из `workspace.list` —
 * тогда по name + branch, только если совпадение однозначно (как Git Control, research/git-control-worker §6).
 */
export async function resolveWorkspace(orca) {
  if (!orca.host.has?.('workspace.list') || !orca.host.has?.('workspace.readContext')) {
    throw new SentryError('This Orca version cannot list workspaces', { errorCode: 'workspace_not_found' });
  }
  const ctx = await orca.host.call('workspace.readContext', {}).catch(() => null);
  if (!ctx) {
    throw new SentryError('No focused workspace', { errorCode: 'workspace_not_found' });
  }
  const list = await orca.host.call('workspace.list', {}).catch((e) => {
    throw new SentryError(`Orca could not list workspaces: ${e?.message || e}`, { errorCode: 'workspace_not_found' });
  });
  const { workspaces = [] } = list ?? {};
  let ws = ctx.workspaceId ? workspaces.find((w) => w.id === ctx.workspaceId) : null;
  if (!ws) {
    const hits = workspaces.filter((w) => w.name === ctx.displayName && w.branch === ctx.branch);
    ws = hits.length === 1 ? hits[0] : null;
  }
  if (!ws?.path) {
    throw new SentryError('The focused workspace is not found in Orca', { errorCode: 'workspace_not_found' });
  }
  // Файл пишет воркер на этой машине: workspace на ssh/runtime-хосте ему недоступен.
  if (ws.hostId && ws.hostId !== 'local') {
    throw new SentryError(`Workspace "${ws.name}" is on another host`, { errorCode: 'workspace_remote' });
  }
  // contextId — id из readContext: им же фрейм таба узнаёт свой workspace (tab.show чужому табу не нужен).
  return { id: ws.id, path: ws.path, contextId: idOrNull(ctx.workspaceId) };
}

/**
 * `<root>/.git` → путь к `info/exclude`, как его находит git: каталог `.git` — сам; файл `.git` (worktree, в т. ч.
 * воркспейсы Orca) — `gitdir:` → `commondir` → общий каталог репозитория. Не git или каталоги не похожи на git
 * (нет `HEAD`) — null: exclude пропускается, каталоги «где попало» не создаются.
 */
export async function gitExcludePath(root) {
  const dotGit = path.join(root, '.git');
  const st = await stat(dotGit).catch(() => null);
  let gitDir = null;
  if (st?.isDirectory()) {
    gitDir = dotGit;
  } else if (st?.isFile()) {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(dotGit, 'utf8'));
    gitDir = m ? path.resolve(root, m[1]) : null;
  }
  if (!gitDir || !(await isGitDir(gitDir))) {
    return null;
  }
  let common = gitDir;
  try {
    common = path.resolve(gitDir, (await readFile(path.join(gitDir, 'commondir'), 'utf8')).trim());
  } catch (e) {
    if (e.code !== 'ENOENT') {
      throw e;
    }
  }
  return (await isGitDir(common)) ? path.join(common, 'info', 'exclude') : null;
}

const isGitDir = async (dir) =>
  (await stat(dir).then(
    (s) => s.isDirectory(),
    () => false,
  )) &&
  stat(path.join(dir, 'HEAD')).then(
    () => true,
    () => false,
  );

/** Добавить маркер в `info/exclude` один раз (до записи файла — в `git status` он не появляется). true — дописали. */
export async function excludeMarker(root) {
  const file = await gitExcludePath(root);
  if (!file) {
    return false;
  }
  const cur = await readFile(file, 'utf8').catch((e) => {
    if (e.code === 'ENOENT') {
      return '';
    }
    throw e;
  });
  if (cur.split(/\r?\n/).some((line) => line.trim() === MARKER || line.trim() === `/${MARKER}`)) {
    return false;
  }
  // Только info/ внутри уже существующего git-каталога, без recursive.
  await mkdir(path.dirname(file)).catch((e) => {
    if (e.code !== 'EEXIST') {
      throw e;
    }
  });
  await appendFile(file, `${cur && !cur.endsWith('\n') ? '\n' : ''}${MARKER}\n`);
  return true;
}

/**
 * Открыть маркер табом: `editor.open` (Orca фокусирует уже открытый документ, второго не создаёт). Открытие может
 * разово промахнуться, пока Orca занята, — один повтор через 400 мс.
 */
export async function openMarker(orca, ws, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const openEditor = () => orca.host.call('editor.open', { workspaceId: ws.id, path: MARKER });
  try {
    await openEditor();
  } catch (e) {
    orca.log(`tab.open: ${e?.message || e}; retrying`);
    await sleep(RETRY_MS);
    try {
      await openEditor();
    } catch (e2) {
      throw new SentryError(`Orca could not open the tab: ${e2?.message || e2}`, { errorCode: 'tab_open_failed' });
    }
  }
}

const markerNotFile = () =>
  new SentryError(`${MARKER} in the workspace root is not a regular file`, { errorCode: 'marker_not_file' });

/**
 * Записать маркер, не проходя по ссылке: закоммиченный `Sentry.sentry -> ~/.zshrc` перезаписал бы цель. lstat даёт
 * понятную ошибку, O_NOFOLLOW закрывает гонку между lstat и open (на Windows флага нет — остаётся lstat).
 */
export async function writeMarker(file, text) {
  const st = await lstat(file).catch((e) => {
    if (e.code === 'ENOENT') {
      return null;
    }
    throw e;
  });
  if (st && !st.isFile()) {
    throw markerNotFile();
  }
  const flags = FS.O_WRONLY | FS.O_CREAT | FS.O_TRUNC | (FS.O_NOFOLLOW ?? 0);
  const fh = await open(file, flags, 0o644).catch((e) => {
    throw e.code === 'ELOOP' ? markerNotFile() : e;
  });
  try {
    await fh.writeFile(text);
  } finally {
    await fh.close();
  }
}

// Параллельные tab.open не должны дописать строку в exclude дважды (оба прочли файл без неё).
let excludeQueue = Promise.resolve();

/**
 * tab.open { issueId?, connectionId? } → { opened: true, path }: workspace → exclude → маркер → открыть; затем событие
 * `tab.show` уже открытому табу — при неизменном маркере (та же issue) onDidChange не придёт. Без connectionId
 * (status bar, команда) — null: таб остаётся на своём подключении.
 */
export async function openTab(orca, input = {}, deps = {}) {
  const ws = await resolveWorkspace(orca);
  const connectionId = idOrNull(input?.connectionId);
  const issueId = idOrNull(input?.issueId);
  const excluded = excludeQueue.then(() => excludeMarker(ws.path));
  excludeQueue = excluded.catch(() => {});
  try {
    await excluded;
  } catch (e) {
    orca.log(`tab.open: git exclude not updated: ${e?.message || e}`);
  }
  const file = path.join(ws.path, MARKER);
  await writeMarker(file, markerContent({ connectionId, issueId }));
  await openMarker(orca, ws, deps);
  try {
    orca.panels.post(EVENTS.tabShow, { workspaceId: ws.contextId, connectionId, issueId });
  } catch (e) {
    orca.log(`panels.post ${EVENTS.tabShow}: ${e?.message || e}`);
  }
  return { opened: true, path: file };
}

/** Хендлер tab.open и команда openTab (status bar, палитра). `text` — переводчик воркера (notifier). */
export function registerTab(orca, handle, text) {
  handle(REQUESTS.tabOpen, (input) => openTab(orca, input ?? {}));
  orca.commands.register('openTab', async () => {
    try {
      await openTab(orca, {});
      return text.t('tab.opened');
    } catch (e) {
      return text.errorText(e);
    }
  });
}
