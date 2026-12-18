// Full-screen tab (ORC-6, ADR 0012): an Orca custom editor opens only via a file, so the worker writes the
// Sentry.sentry marker into the current workspace root (excluded from git) and opens it as a tab.
import { constants as FS } from 'node:fs';
import { appendFile, lstat, mkdir, open, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { SentryError } from './errors.mjs';
import { EVENTS, REQUESTS } from './protocol.mjs';

// Lowercase extension: the Orca phone client matches it case-sensitively (pitfalls).
export const MARKER = 'Sentry.sentry';
const RETRY_MS = 400;

const idOrNull = (v) => (typeof v === 'string' && v ? v : null);

/** Marker: `{ connectionId, issueId }` + newline; the format is frozen by ticket ORC-6. */
export const markerContent = ({ connectionId = null, issueId = null } = {}) =>
  `${JSON.stringify({ connectionId: idOrNull(connectionId), issueId: idOrNull(issueId) })}\n`;

/**
 * Focused Orca workspace → { id, path }. `readContext().workspaceId` may not match the id from `workspace.list`,
 * then by name + branch, only if the match is unambiguous (as in Git Control, research/git-control-worker §6).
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
  // The worker writes the file on this machine: a workspace on an ssh/runtime host is unreachable for it.
  if (ws.hostId && ws.hostId !== 'local') {
    throw new SentryError(`Workspace "${ws.name}" is on another host`, { errorCode: 'workspace_remote' });
  }
  // contextId is the id from readContext: the tab frame uses it to recognize its own workspace (tab.show is not needed by a foreign tab).
  return { id: ws.id, path: ws.path, contextId: idOrNull(ctx.workspaceId) };
}

/**
 * `<root>/.git` → path to `info/exclude`, as git finds it: a `.git` directory is itself; a `.git` file (worktree, incl.
 * Orca workspaces) → `gitdir:` → `commondir` → the repository's common directory. Not git, or the directories do not look
 * like git (no `HEAD`): null, exclude is skipped and directories are not created "just anywhere".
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

/** Add the marker to `info/exclude` once (before writing the file, so it never shows in `git status`). true: appended. */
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
  // Only info/ inside an already existing git directory, not recursive.
  await mkdir(path.dirname(file)).catch((e) => {
    if (e.code !== 'EEXIST') {
      throw e;
    }
  });
  await appendFile(file, `${cur && !cur.endsWith('\n') ? '\n' : ''}${MARKER}\n`);
  return true;
}

/**
 * Open the marker as a tab: `editor.open` (Orca focuses an already open document and does not create a second one). Opening may
 * miss once while Orca is busy, so retry once after 400 ms.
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
 * Write the marker without following a link: a committed `Sentry.sentry -> ~/.zshrc` would overwrite the target. lstat gives
 * a clear error, O_NOFOLLOW closes the race between lstat and open (Windows has no such flag, so only lstat remains).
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

// Parallel tab.open calls must not append the line to exclude twice (both read the file without it).
let excludeQueue = Promise.resolve();

/**
 * tab.open { issueId?, connectionId? } → { opened: true, path }: workspace → exclude → marker → open; then the
 * `tab.show` event to an already open tab, since with an unchanged marker (same issue) onDidChange will not fire. Without
 * connectionId (status bar, command): null, the tab stays on its own connection.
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

/** tab.open handler and the openTab command (status bar, palette). `text` is the worker translator (notifier). */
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
