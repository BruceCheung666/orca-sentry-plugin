// Workspace (git repo) → Sentry connection + project (ORC-47). Local side: git remotes read from the config file (no git
// process); Sentry side: org-scoped repos + code-mappings + projects, read-only (guardrail 3). No UI yet.
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { SentryError } from './errors.mjs';
import { REQUESTS } from './protocol.mjs';
import { apiBase, orgPath, request } from './sentry-api.mjs';
import { resolveWorkspace } from './workspace.mjs';

export const CACHE_TTL_MS = 5 * 60_000;
// A failed connection is not asked again right away (a down server would cost 15 s per panel refresh).
export const ERROR_TTL_MS = 30_000;
export const MAX_PAGES = 10;
const PER_PAGE = 100;
const MAX_CANDIDATES = 20;
const MAX_TEXT = 200;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_POINTER_BYTES = 4096; // `.git` file, `commondir`
const MAX_URL = 2048;
// Repo `url` is normally set by Sentry; this only covers a missing one for the SaaS hosts of the providers.
// GitLab is deliberately absent: it is mostly self-hosted, so gitlab.com cannot be assumed.
const PROVIDER_HOSTS = {
  'integrations:github': 'github.com',
  'integrations:bitbucket': 'bitbucket.org',
};

// ---------- remote URL → `host/owner/name` ----------

const SCHEMES = new Set(['http:', 'https:', 'ssh:', 'git:', 'git+ssh:', 'ssh+git:']);

const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

const joinKey = (host, rawPath) => {
  const p = safeDecode(rawPath)
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
  return host && p ? `${host.toLowerCase()}/${p}` : null;
};

/**
 * A git remote URL (https, ssh://, git://, scp-like `git@host:owner/name.git`) → `host/owner/name`: host in lowercase,
 * without userinfo/port/`.git`/trailing slash. A local path, `file://` or garbage → null. The result never carries credentials.
 */
export function normalizeRemote(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s || s.length > MAX_URL) {
    return null;
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    let u;
    try {
      u = new URL(s);
    } catch {
      return null;
    }
    return SCHEMES.has(u.protocol.toLowerCase()) ? joinKey(u.hostname, u.pathname) : null;
  }
  // scp-like; a one-letter "host" is a Windows drive (`C:\repo`), which git also treats as a path.
  const m = /^(?:[^@/\s]+@)?([^:/@\s]{2,}):(?!\/\/)(.+)$/.exec(s);
  return m ? joinKey(m[1], m[2]) : null;
}

// ---------- git config ----------

const ESCAPES = { n: '\n', t: '\t', b: '\b', '"': '"', '\\': '\\' };

/** The value of a config line: quotes, escapes, an unquoted `#`/`;` starts a comment. */
function configValue(raw) {
  let out = '';
  let quoted = false;
  let tail = 0; // out.length without trailing unquoted whitespace
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\\' && i + 1 < raw.length) {
      out += ESCAPES[raw[i + 1]] ?? raw[i + 1];
      tail = out.length;
      i++;
    } else if (c === '"') {
      quoted = !quoted;
      tail = out.length;
    } else if (!quoted && (c === '#' || c === ';')) {
      break;
    } else {
      out += c;
      if (quoted || !/\s/.test(c)) {
        tail = out.length;
      }
    }
  }
  return out.slice(0, tail);
}

/** `[remote "x"]` + `url = …` of a git config text → [{ name, url }] (raw URLs, in memory only: they may hold credentials). */
export function parseRemotes(text) {
  const lines = String(text ?? '')
    .replace(/\\\r?\n/g, '')
    .split(/\r?\n/);
  const remotes = [];
  let name = null;
  for (const line of lines) {
    const t = line.trim();
    if (!t || t[0] === '#' || t[0] === ';') {
      continue;
    }
    const section = /^\[\s*([^\s\]"]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(t);
    if (section) {
      name = section[1].toLowerCase() === 'remote' && t.includes('"') ? (section[2] ?? '') : null;
      continue;
    }
    const kv = name !== null ? /^([A-Za-z][\w-]*)\s*=\s*(.*)$/.exec(t) : null;
    if (kv && kv[1].toLowerCase() === 'url') {
      const v = configValue(kv[2]);
      if (v) {
        remotes.push({ name, url: v });
      }
    }
  }
  return remotes;
}

/** `[remote "x"]` + `url = …` of a git config text → raw URLs (in memory only, they may hold credentials). */
export const parseRemoteUrls = (text) => parseRemotes(text).map((r) => r.url);

const defaultFs = { readFile: (p) => readFile(p, 'utf8'), stat };

async function readSmall(fs, file, max = MAX_FILE_BYTES) {
  const st = await fs.stat(file).catch(() => null);
  if (!st?.isFile() || st.size > max) {
    return null;
  }
  return fs.readFile(file, 'utf8').catch(() => null);
}

// As in workspace.mjs gitExcludePath: a directory with `HEAD` looks like git, anything else is not read "just anywhere".
async function isGitDir(fs, dir) {
  const st = await fs.stat(dir).catch(() => null);
  return !!st?.isDirectory() && !!(await fs.stat(path.join(dir, 'HEAD')).catch(() => null));
}

/**
 * The config of the repository a workspace root belongs to: `.git` directory → its `config`; `.git` file (a linked worktree,
 * an Orca workspace) → `gitdir:` → `commondir` → the main repository's `config` (remotes are shared by all worktrees).
 * Both directories must look like git (have `HEAD`), else null.
 */
export async function gitConfigPath(root, fs = defaultFs) {
  const dotGit = path.join(root, '.git');
  const st = await fs.stat(dotGit).catch(() => null);
  let gitDir = null;
  if (st?.isDirectory()) {
    gitDir = dotGit;
  } else if (st?.isFile()) {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec((await readSmall(fs, dotGit, MAX_POINTER_BYTES)) ?? '');
    gitDir = m ? path.resolve(root, m[1]) : null;
  }
  if (!gitDir || !(await isGitDir(fs, gitDir))) {
    return null;
  }
  const common = (await readSmall(fs, path.join(gitDir, 'commondir'), MAX_POINTER_BYTES))?.trim();
  const commonDir = common ? path.resolve(gitDir, common) : gitDir;
  return (await isGitDir(fs, commonDir)) ? path.join(commonDir, 'config') : null;
}

/** Normalised unique remote keys (`host/owner/name`) of the workspace; not a git repo / no config → []. */
export async function readRemoteKeys(root, fs = defaultFs) {
  const file = await gitConfigPath(root, fs);
  const text = file ? await readSmall(fs, file) : null;
  const keys = new Set();
  for (const url of parseRemoteUrls(text)) {
    const key = normalizeRemote(url);
    if (key) {
      keys.add(key);
    }
  }
  return [...keys];
}

/** The key (`host/owner/name`) of one named remote (first usable url), or null: not a git repo, no such remote, a local path. */
export async function readRemoteKey(root, remoteName, fs = defaultFs) {
  const file = await gitConfigPath(root, fs);
  const text = file ? await readSmall(fs, file) : null;
  for (const r of parseRemotes(text)) {
    const key = r.name === remoteName ? normalizeRemote(r.url) : null;
    if (key) {
      return key;
    }
  }
  return null;
}

// ---------- Sentry side ----------

const str = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, MAX_TEXT) : '');
const lower = (s) => s.toLowerCase();

/** A Sentry repo → its match key: the `url`, else the provider's SaaS host + `name`. */
function repoKey(r) {
  const fromUrl = normalizeRemote(typeof r?.url === 'string' ? r.url : '');
  if (fromUrl) {
    return fromUrl;
  }
  const host = PROVIDER_HOSTS[r?.provider?.id];
  return host && typeof r?.name === 'string' ? joinKey(host, r.name) : null;
}

/** All pages by the `Link` cursor, at most MAX_PAGES; → { items, truncated }: `truncated` — there was a next page we did not read. */
async function pages(conn, rest, query) {
  const items = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await request(conn, orgPath(conn.org, rest), { query: { ...query, per_page: PER_PAGE, cursor } });
    items.push(...(Array.isArray(res.data) ? res.data : []));
    if (!res.next?.results) {
      return { items, truncated: false };
    }
    cursor = res.next.cursor;
  }
  return { items, truncated: true };
}

const truncatedWarning = (scope) => ({
  scope,
  code: 'truncated',
  message: `Stopped after ${MAX_PAGES} pages of ${PER_PAGE}; the list is incomplete`,
});

/** The error for the response: a stable code + a text without the `[code] ` prefix; Sentry text is already scrubbed of the token. */
export function describeError(e) {
  return {
    code: e?.errorCode || 'action_failed',
    message: String(e?.message ?? e)
      .replace(/^\[[a-z_]+\] /, '')
      .slice(0, MAX_TEXT + 100),
  };
}

/** The data of one connection, only what matching needs: { repos, mappings, projects, warnings }. Throws if `repos` fails. */
async function fetchSentryData(conn) {
  const warnings = [];
  // A failed or cut list is a warning (the others still work); `repos` is the only fatal one.
  const lookup = (scope, loaded, pick) =>
    loaded.then(
      ({ items, truncated }) => {
        if (truncated) {
          warnings.push(truncatedWarning(scope));
        }
        return items.flatMap(pick);
      },
      (e) => {
        warnings.push({ scope, ...describeError(e) });
        return [];
      },
    );
  const reposPage = await pages(conn, 'repos/');
  if (reposPage.truncated) {
    warnings.push(truncatedWarning('repos'));
  }
  const repos = reposPage.items.flatMap((r) => {
    const key = repoKey(r);
    return key && r?.id != null ? [{ id: str(r.id), name: str(r.name), key: lower(key) }] : [];
  });
  // `project=-1`: without it Sentry returns only the mappings of projects the user is a member of.
  const [mappings, projects] = await Promise.all([
    lookup('code-mappings', pages(conn, 'code-mappings/', { project: -1 }), (m) =>
      m?.repoId != null && m?.projectSlug ? [{ repoId: str(m.repoId), slug: str(m.projectSlug) }] : [],
    ),
    lookup('projects', pages(conn, 'projects/'), (p) =>
      p?.slug ? [{ slug: str(p.slug), name: str(p.name || p.slug) }] : [],
    ),
  ]);
  return { repos, mappings, projects, warnings };
}

/**
 * Pure matcher. remoteKeys: normalised workspace remotes; sources: per connection `{ connectionId, name, url, org, data }` or
 * `{ …, error }`. → `{ state, match, candidates, errors }`; ids/slugs/names only. Contract: `mapped` only when nothing is in doubt —
 * any error of another connection, or a truncated `repos`/`code-mappings` list, turns a single code-mapping hit into `suggested`;
 * `unmapped` only when nothing that could hide a match failed (else `unknown`).
 */
export function matchWorkspace(remoteKeys, sources) {
  const remotes = new Set(remoteKeys.map(lower));
  const errors = [];
  const mapped = new Map();
  const guessed = new Map();
  let blocked = false;
  for (const s of sources) {
    const where = { connectionId: s.connectionId };
    if (s.error) {
      errors.push({ ...where, scope: 'connection', ...s.error });
      blocked = true;
      continue;
    }
    const { repos, mappings, projects, warnings } = s.data;
    for (const w of warnings) {
      errors.push({ ...where, ...w });
    }
    const hits = repos.filter((r) => remotes.has(r.key));
    // An unread tail of `repos/` may hold the repo; a missing `code-mappings/` may hold its mapping (only if a repo matched).
    if (
      warnings.some((w) => w.scope === 'repos') ||
      (hits.length && warnings.some((w) => w.scope === 'code-mappings'))
    ) {
      blocked = true;
    }
    const add = (map, source, slug, repo) => {
      // The same org of the same host behind two connections is one project, not an ambiguity.
      const id = `${apiBase(s.url)}|${lower(s.org)}|${slug}`;
      if (!map.has(id)) {
        map.set(id, { connectionId: s.connectionId, org: s.org, projectSlug: slug, repo, source });
      }
    };
    for (const repo of hits) {
      const own = mappings.filter((m) => m.repoId === repo.id);
      for (const m of own) {
        add(mapped, 'code-mapping', m.slug, repo.name);
      }
      // No code mapping: the project named like the repository is only a suggestion.
      const short = lower(repo.name.split('/').pop());
      for (const proj of own.length ? [] : projects.filter((x) => lower(x.slug) === short)) {
        add(guessed, 'slug', proj.slug, repo.name);
      }
    }
  }
  const pick = mapped.size ? mapped : guessed;
  const candidates = [...pick.values()].slice(0, MAX_CANDIDATES);
  if (!pick.size) {
    return { state: blocked ? 'unknown' : 'unmapped', match: null, candidates, errors };
  }
  if (pick.size > 1) {
    return { state: 'ambiguous', match: null, candidates, errors };
  }
  const [match] = candidates;
  // `mapped` is a claim of certainty: a failed connection might hold a second target, a cut list (repos / code-mappings)
  // a second repo or mapping of this one. Then it is only `suggested`.
  const doubt = errors.some(
    (e) => e.connectionId !== match.connectionId || (e.code === 'truncated' && e.scope !== 'projects'),
  );
  return { state: mapped.size && !doubt ? 'mapped' : 'suggested', match, candidates, errors };
}

const invalid = (message) => {
  const e = new SentryError(message, { errorCode: 'invalid_params' });
  e.code = 'invalid_params';
  return e;
};

/** Workspace root: the given `workspaceId` from `workspace.list`, else the focused one. Not a local one → an error. */
async function workspaceRoot(orca, resolveFocused, workspaceId) {
  if (workspaceId === undefined || workspaceId === null) {
    return (await resolveFocused(orca)).path;
  }
  if (typeof workspaceId !== 'string' || !workspaceId || workspaceId.length > 200) {
    throw invalid('workspaceId must be a non-empty string');
  }
  const list = await orca.host.call('workspace.list', {}).catch(() => null);
  const ws = list?.workspaces?.find((w) => w.id === workspaceId);
  if (!ws?.path) {
    throw new SentryError('The workspace is not found in Orca', { errorCode: 'workspace_not_found' });
  }
  if (ws.hostId && ws.hostId !== 'local') {
    throw new SentryError(`Workspace "${ws.name}" is on another host`, { errorCode: 'workspace_remote' });
  }
  return ws.path;
}

export function createRepoMap(
  orca,
  connections,
  { resolveFocused = resolveWorkspace, fs = defaultFs, now = Date.now } = {},
) {
  const cache = new Map(); // `${id}|${url}|${org}` -> { at, ttl, promise }; the key follows an edit of the connection
  const cacheKey = (c) => `${c.id}|${c.url}|${c.org}`;

  // Entries of deleted/edited connections and expired ones go away on every resolve, so the Map does not grow.
  function prune(list) {
    const live = new Set(list.map(cacheKey));
    for (const [key, entry] of cache) {
      if (!live.has(key) || now() - entry.at >= entry.ttl) {
        cache.delete(key);
      }
    }
  }

  function sentryData(conn) {
    const key = cacheKey(conn);
    const hit = cache.get(key);
    if (hit && now() - hit.at < hit.ttl) {
      return hit.promise;
    }
    const entry = { at: now(), ttl: CACHE_TTL_MS, promise: null };
    entry.promise = fetchSentryData(conn).then(
      (data) => ({ data }),
      (e) => {
        // The error lives ERROR_TTL_MS from its arrival, not from the start of a slow (timed out) request.
        entry.at = now();
        entry.ttl = ERROR_TTL_MS;
        return { error: describeError(e) };
      },
    );
    cache.set(key, entry);
    return entry.promise;
  }

  async function source(item) {
    const head = { connectionId: item.id, name: item.name, url: item.url, org: item.org };
    try {
      return { ...head, ...(await sentryData(await connections.resolveConnection({ connectionId: item.id }))) };
    } catch (e) {
      return { ...head, error: describeError(e) };
    }
  }

  /** repos.resolve { workspaceId? } → { state, match, candidates, errors, remotes, connections }. */
  async function resolve(input = {}) {
    const root = await workspaceRoot(orca, resolveFocused, input?.workspaceId);
    const remoteKeys = await readRemoteKeys(root, fs);
    const { connections: list } = await connections.list();
    prune(list);
    const sources = remoteKeys.length ? await Promise.all(list.map(source)) : [];
    const result = remoteKeys.length
      ? matchWorkspace(remoteKeys, sources)
      : { state: 'unmapped', match: null, candidates: [], errors: [] };
    return { ...result, remotes: remoteKeys.length, connections: list.length };
  }

  return { resolve, cacheSize: () => cache.size };
}

/** Registers repos.resolve on top of the connections API (registerConnections). */
export function registerRepoMap(orca, handle, connections) {
  const r = createRepoMap(orca, connections);
  handle(REQUESTS.reposResolve, (input) => r.resolve(input ?? {}));
  return r;
}
