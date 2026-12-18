// "Close after merge" (ORC-50): a timer notices that the branch of a worktree linked to a Sentry issue is merged into the
// repository's default branch and records a proposal; the issue is resolved only when the user clicks (merge.resolve).
// Security: git runs only through execFile with an argument array (no shell), from a trusted cwd (the plugin's own folder, never the
// repository: on Windows a bare `git` is also looked up in the cwd) with the worktree given as `git -C <path>`, a timeout and an
// output cap; branch names are validated and turned into object ids before they reach a command; nothing from Sentry is ever
// given to git or into the comment. The feature is off per repository: while off, no git process and no request is made.
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SentryError } from './errors.mjs';
import { EVENTS, REQUESTS } from './protocol.mjs';
import { gitConfigPath, readRemoteKey } from './repo-map.mjs';
import { orgPath, request } from './sentry-api.mjs';
import { resolveWorkspace } from './workspace.mjs';

export const MERGED_PREFIX = 'merged.v1:';
export const SETTINGS_KEY = 'autoclose.v1';
export const CHECK_MS = 5 * 60_000;
export const FIRST_DELAY_MS = 30_000;
// A panel-triggered check right after another one is a no-op.
export const MIN_GAP_MS = 30_000;
// A claim that never finished (worker restart mid-resolve) is offered again after this long.
export const CLAIM_STALE_MS = 15 * 60_000;
export const RETRY_DELAYS_MS = Object.freeze([1000, 3000]);
const MAX_RETRY_WAIT_MS = 10_000;
const MAX_ITEMS = 500;
const MAX_WORKSPACES_PER_RUN = 50;
const GIT_TIMEOUT_MS = 20_000;
const FETCH_TIMEOUT_MS = 60_000;
const MAX_GIT_OUTPUT = 64 * 1024;
const MAX_REF = 200;
const MAX_REPO_KEYS = 5;
const MAX_KEY = 300;
// The one remote the plugin looks at: it is both the repository identity and the merge target (origin/HEAD).
const REMOTE = 'origin';
// Newest reflog entries read: bounded so the output stays far below MAX_GIT_OUTPUT.
const REFLOG_ENTRIES = 100;
// The folder git is started from; the repository's own folders are never used as the working directory of the process.
const TRUSTED_CWD = path.dirname(fileURLToPath(import.meta.url));
const STATUSES = new Set(['pending', 'resolving', 'done', 'dismissed']);

const REF_CHARS = /^[A-Za-z0-9._/-]+$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const ISSUE_ID = /^\d{1,20}$/;
const SHORT_ID = /^[\w.-]{1,64}$/;
const WORKSPACE_ID = /^[\w.:-]{1,200}$/;
const MAX_CONNECTION_ID = 100;
// Reflog subjects of work done on the branch itself; a fast-forward or a rebase of an untouched branch is none of them.
const OWN_WORK = /^(?:commit|cherry-pick|revert|am)\b/i;

// ---------- validation ----------

const invalid = (message) => {
  const e = new SentryError(message, { errorCode: 'invalid_params' });
  e.code = 'invalid_params';
  return e;
};

/** A ref or remote name that is safe to put into a git command: no leading `-`, no `..`, no whitespace or shell characters. */
export function isSafeRef(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= MAX_REF &&
    REF_CHARS.test(name) &&
    !name.startsWith('-') &&
    !name.startsWith('/') &&
    !name.endsWith('/') &&
    !name.endsWith('.') &&
    !name.endsWith('.lock') &&
    !name.includes('..') &&
    !name.includes('//')
  );
}

/** `refs/heads/x` or `x` from workspace.list → `x`; anything unsafe → null. */
export function normalizeBranch(raw) {
  const name = typeof raw === 'string' ? raw.replace(/^refs\/heads\//, '') : '';
  return isSafeRef(name) ? name : null;
}

const checkConnectionId = (v) => {
  if (typeof v !== 'string' || v === '' || v.length > MAX_CONNECTION_ID) {
    throw invalid('connectionId must be a non-empty string');
  }
  return v;
};
const checkIssueId = (v) => {
  const id = typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  if (!ISSUE_ID.test(id)) {
    throw invalid('issueId must be a numeric issue id');
  }
  return id;
};
const checkWorkspaceId = (v) => {
  if (typeof v !== 'string' || !WORKSPACE_ID.test(v)) {
    throw invalid('workspaceId is not a valid workspace id');
  }
  return v;
};

function parseTarget(input) {
  const o = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    connectionId: checkConnectionId(o.connectionId),
    issueId: checkIssueId(o.issueId),
    workspaceId: checkWorkspaceId(o.workspaceId),
  };
}

// ---------- git ----------

// Per-call config: no repository hooks, no fsmonitor command, no `ext::` transport, no auto gc from a background fetch.
const GIT_CONFIG = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'protocol.ext.allow=never',
  '-c',
  'gc.auto=0',
  '-c',
  'maintenance.auto=false',
];

// Variables that would point git at another repository, index or config than the one named by `-C`.
const REDIRECTING_ENV =
  /^(?:GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_COMMON_DIR|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_PREFIX|GIT_NAMESPACE|GIT_CONFIG.*)$/;

/**
 * git runner: (worktree, args, { timeoutMs }) → { code, stdout }; it runs `git -C <worktree> …` with `trustedCwd` as the process's
 * working directory. Never rejects, never uses a shell; a non-zero exit, a timeout, an output over the cap and a missing binary are
 * all just a non-zero `code`; the runner's `missing` flag is set once git was not found. The user's GIT_SSH_COMMAND is left alone.
 */
export function createGit({ execFileFn = execFile, env = process.env, trustedCwd = TRUSTED_CWD } = {}) {
  const fullEnv = Object.fromEntries(Object.entries(env).filter(([k]) => !REDIRECTING_ENV.test(k)));
  Object.assign(fullEnv, { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: 'true', LC_ALL: 'C' });
  const run = (worktree, args, { timeoutMs = GIT_TIMEOUT_MS } = {}) =>
    new Promise((resolve) => {
      const options = {
        cwd: trustedCwd,
        env: fullEnv,
        timeout: timeoutMs,
        maxBuffer: MAX_GIT_OUTPUT,
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
      };
      execFileFn('git', ['-C', worktree, ...GIT_CONFIG, ...args], options, (err, stdout) => {
        if (!err) {
          resolve({ code: 0, stdout: String(stdout ?? '') });
          return;
        }
        run.missing ||= err.code === 'ENOENT';
        resolve({
          code: typeof err.code === 'number' ? err.code : -1,
          stdout: typeof stdout === 'string' ? stdout : '',
        });
      });
    });
  run.missing = false;
  return run;
}

const lines = (text) =>
  String(text)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
const short = (sha) => sha.slice(0, 7);

/** A full ref (`refs/…`, composed by us) → the commit id it points to, or null. */
async function revParse(git, cwd, ref) {
  const r = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  const sha = r.code === 0 ? r.stdout.trim() : '';
  return SHA.test(sha) ? sha : null;
}

/** `origin/HEAD` → { ref, short, branch } (names only; the commit is resolved after the fetch), or null. */
export async function resolveTargetRef(git, cwd) {
  const r = await git(cwd, ['symbolic-ref', '--quiet', `refs/remotes/${REMOTE}/HEAD`]);
  const m = r.code === 0 ? /^refs\/remotes\/origin\/(\S+)$/.exec(r.stdout.trim()) : null;
  if (!m || !isSafeRef(m[1])) {
    return null;
  }
  return { ref: `refs/remotes/${REMOTE}/${m[1]}`, short: `${REMOTE}/${m[1]}`, branch: m[1] };
}

/** `git fetch` of the one remote; a failure (offline) is not fatal: the check then runs on what is already fetched. */
export async function fetchRemote(git, cwd) {
  const r = await git(
    cwd,
    ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--', REMOTE],
    { timeoutMs: FETCH_TIMEOUT_MS },
  );
  return r.code === 0;
}

// The last commit on the first-parent line of the target that brought the branch in: the merge commit, else the branch tip itself.
async function mergeCommit(git, cwd, tip, targetSha) {
  if (tip === targetSha) {
    return tip;
  }
  const r = await git(cwd, [
    'rev-list',
    '--first-parent',
    '--merges',
    '--ancestry-path',
    '--reverse',
    `${tip}..${targetSha}`,
  ]);
  for (const c of lines(r.stdout)
    .filter((l) => SHA.test(l))
    .slice(0, 20)) {
    // The first merge on the way whose first parent does not yet contain the branch is the one that merged it.
    if ((await git(cwd, ['merge-base', '--is-ancestor', tip, `${c}^1`])).code === 1) {
      return c;
    }
  }
  return tip;
}

/**
 * Is the branch merged into the target? Order: an own commit must exist (the reflog says the branch ever got a commit of its own:
 * an untouched or merely fast-forwarded branch is not "merged"), then ancestry (merge commit, fast-forward), then — for squash and
 * rebase merges — a merge of the branch into the target that changes nothing. → { merged, reason, commit? }. Invalid names return
 * before any git process starts.
 */
export async function checkMerged(git, cwd, rawBranch, target) {
  const no = (reason) => ({ merged: false, reason });
  const branch = normalizeBranch(rawBranch);
  if (!branch) {
    return no('invalid_branch');
  }
  if (branch === target.branch) {
    return no('default_branch');
  }
  const tip = await revParse(git, cwd, `refs/heads/${branch}`);
  if (!tip) {
    return no('missing_branch');
  }
  const targetSha = await revParse(git, cwd, target.ref);
  if (!targetSha) {
    return no('missing_target');
  }
  const reflog = await git(cwd, [
    'reflog',
    'show',
    '--format=%gs',
    '-n',
    String(REFLOG_ENTRIES),
    `refs/heads/${branch}`,
  ]);
  if (reflog.code !== 0 || !lines(reflog.stdout).some((l) => OWN_WORK.test(l))) {
    return no('no_own_commits');
  }
  const anc = await git(cwd, ['merge-base', '--is-ancestor', tip, targetSha]);
  if (anc.code === 0) {
    return { merged: true, reason: 'ancestor', commit: await mergeCommit(git, cwd, tip, targetSha) };
  }
  if (anc.code !== 1) {
    return no('git_failed');
  }
  const base = await git(cwd, ['merge-base', tip, targetSha]);
  const baseSha = base.code === 0 ? base.stdout.trim() : '';
  if (!SHA.test(baseSha)) {
    return no('no_merge_base');
  }
  const trees = await git(cwd, ['rev-parse', `${tip}^{tree}`, `${baseSha}^{tree}`, `${targetSha}^{tree}`]);
  const [tipTree, baseTree, targetTree] = lines(trees.stdout);
  if (trees.code !== 0 || !SHA.test(targetTree ?? '')) {
    return no('git_failed');
  }
  // A branch whose net change is nothing has nothing to merge.
  if (tipTree === baseTree) {
    return no('no_net_change');
  }
  const mt = await git(cwd, ['merge-tree', '--write-tree', targetSha, tip]);
  if (mt.code === 0 && lines(mt.stdout)[0] === targetTree) {
    return { merged: true, reason: 'tree', commit: targetSha };
  }
  return no(mt.code === 0 || mt.code === 1 ? 'not_merged' : 'git_failed');
}

// ---------- proposal state ----------

const cleanKeys = (v) =>
  (Array.isArray(v) ? v : [])
    .filter((k) => typeof k === 'string' && k.length > 0 && k.length <= MAX_KEY)
    .slice(0, MAX_REPO_KEYS);

// From storage we take only valid records with known fields; one (issue, workspace) pair appears once.
function sanitize(value) {
  const seen = new Set();
  const out = [];
  for (const r of Array.isArray(value?.items) ? value.items : []) {
    if (
      !r ||
      !ISSUE_ID.test(String(r.issueId)) ||
      !WORKSPACE_ID.test(String(r.workspaceId)) ||
      !SHORT_ID.test(String(r.shortId)) ||
      !isSafeRef(r.branch) ||
      !isSafeRef(r.target) ||
      !/^[0-9a-f]{7,64}$/.test(String(r.commit)) ||
      !STATUSES.has(r.status) ||
      !Number.isFinite(r.at)
    ) {
      continue;
    }
    const key = `${r.issueId}|${r.workspaceId}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({
        issueId: String(r.issueId),
        workspaceId: r.workspaceId,
        shortId: r.shortId,
        branch: r.branch,
        target: r.target,
        commit: r.commit,
        kind: r.kind === 'tree' ? 'tree' : 'ancestor',
        repos: cleanKeys(r.repos),
        status: r.status,
        at: r.at,
        updatedAt: Number.isFinite(r.updatedAt) ? r.updatedAt : r.at,
      });
    }
  }
  return out.slice(-MAX_ITEMS);
}

const sameItem = (a, b) => a.issueId === b.issueId && a.workspaceId === b.workspaceId;
const ofItem = (r) => ({
  issueId: r.issueId,
  shortId: r.shortId,
  workspaceId: r.workspaceId,
  branch: r.branch,
  target: r.target,
  commit: r.commit,
  kind: r.kind,
  createdAt: r.at,
});

// ---------- the watcher ----------

// The repository identity is the origin remote only: a fork's `upstream` must not switch the feature on for somebody else's clones.
const originKeys = async (root) => {
  const key = await readRemoteKey(root, REMOTE);
  return key ? [key] : [];
};

export function createMergeWatch(
  orca,
  connections,
  {
    links,
    actions,
    git = createGit(),
    readKeys = originKeys,
    resolveFocused = resolveWorkspace,
    now = Date.now,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    intervalMs = CHECK_MS,
    firstDelayMs = FIRST_DELAY_MS,
  } = {},
) {
  const log = (message) => orca.log?.(`merge-watch: ${message}`);
  const stateKey = (connectionId) => `${MERGED_PREFIX}${connectionId}`;

  // Writes go one at a time: otherwise read-modify-write of storage from parallel requests loses records.
  let queue = Promise.resolve();
  const exclusive = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  /** fn(items) → { items?, value }: `items` (when present) is written back, `value` is the result. */
  const update = (connectionId, fn) =>
    exclusive(async () => {
      const items = sanitize(await orca.storage.get(stateKey(connectionId)));
      const { items: next, value } = await fn(items);
      if (next) {
        await (next.length
          ? orca.storage.set(stateKey(connectionId), { items: next })
          : orca.storage.delete(stateKey(connectionId)));
      }
      return value;
    });

  const post = (connectionIds) => {
    try {
      orca.panels.post(EVENTS.mergeChanged, { connectionIds });
    } catch (e) {
      log(`panels.post: ${e?.message || e}`);
    }
  };

  // ----- the per-repository switch -----

  const readSwitches = async () => {
    const repos = (await orca.storage.get(SETTINGS_KEY))?.repos;
    return new Set(
      Object.entries(repos && typeof repos === 'object' && !Array.isArray(repos) ? repos : {})
        .filter(([k, on]) => on === true && k.length <= MAX_KEY)
        .map(([k]) => k),
    );
  };

  async function setSwitches(keys, enabled) {
    await exclusive(async () => {
      const on = await readSwitches();
      for (const k of keys) {
        enabled ? on.add(k) : on.delete(k);
      }
      const repos = Object.fromEntries([...on].map((k) => [k, true]));
      await (on.size ? orca.storage.set(SETTINGS_KEY, { repos }) : orca.storage.delete(SETTINGS_KEY));
    });
  }

  /** The focused workspace's repository identity (its remotes, no paths) and the switch state. */
  async function autocloseState() {
    let ws;
    try {
      ws = await resolveFocused(orca);
    } catch (e) {
      return {
        available: false,
        reason: e?.errorCode === 'workspace_remote' ? 'remote' : 'no_workspace',
        enabled: false,
        repo: null,
      };
    }
    const keys = await readKeys(ws.path).catch(() => []);
    if (!keys.length) {
      return { available: false, reason: 'no_remote', enabled: false, repo: null };
    }
    const on = await readSwitches();
    return { available: true, reason: null, enabled: keys.some((k) => on.has(k)), repo: keys[0], keys };
  }

  const autoclose = {
    async get() {
      const { keys: _keys, ...s } = await autocloseState();
      return s;
    },
    async set(input) {
      if (typeof input?.enabled !== 'boolean') {
        throw invalid('enabled must be true or false');
      }
      const s = await autocloseState();
      if (!s.available) {
        throw new SentryError('The focused workspace is not a local Git repository with a remote', {
          errorCode: 'merge_no_repo',
        });
      }
      await setSwitches(s.keys, input.enabled);
      // Turning it on is the user's own request: it is not held back by the rate limit of panel-triggered checks.
      if (input.enabled) {
        checkSoon({ force: true });
      }
      return autoclose.get();
    },
  };

  // ----- detection -----

  async function inspect(ws, enabled, run) {
    if ((ws.kind && ws.kind !== 'worktree') || (ws.hostId && ws.hostId !== 'local') || !ws.path) {
      return null;
    }
    const keys = await readKeys(ws.path).catch(() => []);
    if (!keys.some((k) => enabled.has(k))) {
      return null;
    }
    const branch = normalizeBranch(ws.branch);
    if (!branch) {
      // A detached HEAD has no branch; a name that is not a safe ref is dropped (once per pass, without the name).
      if (typeof ws.branch === 'string' && ws.branch && !run.loggedUnsafe) {
        run.loggedUnsafe = true;
        log('a branch name is not a safe git ref name, the worktree is skipped');
      }
      return null;
    }
    const isDir = await stat(ws.path).then(
      (s) => s.isDirectory(),
      () => false,
    );
    if (!path.isAbsolute(ws.path) || !isDir) {
      return null;
    }
    const repoDir = path.dirname((await gitConfigPath(ws.path).catch(() => null)) ?? ws.path);
    let target = run.targets.get(repoDir);
    if (target === undefined) {
      target = await resolveTargetRef(git, ws.path);
      run.targets.set(repoDir, target);
      if (!target && !noHeadLogged.has(repoDir)) {
        noHeadLogged.add(repoDir);
        log('origin/HEAD is not set (or not a safe name), the repository is skipped');
      }
    }
    if (!target) {
      return null;
    }
    if (!run.fetched.has(repoDir)) {
      run.fetched.set(repoDir, await fetchRemote(git, ws.path));
      if (!run.fetched.get(repoDir)) {
        log('git fetch failed, checking against the last fetched state');
      }
    }
    const res = await checkMerged(git, ws.path, branch, target);
    return res.merged
      ? {
          branch,
          target: target.short,
          commit: short(res.commit),
          kind: res.reason === 'tree' ? 'tree' : 'ancestor',
          repos: keys.slice(0, MAX_REPO_KEYS),
        }
      : null;
  }

  let running = false;
  let rerun = false;
  let lastRunAt = 0;
  let passes = 0;
  let inflight = null;
  // One "no origin/HEAD" line per repository for the life of the worker, not one per pass.
  const noHeadLogged = new Set();

  /** One pass over the links of every connection: records a proposal for each newly merged linked worktree. Never writes to Sentry. */
  async function runOnce() {
    if (running) {
      return { skipped: 'busy' };
    }
    running = true;
    try {
      const enabled = await readSwitches();
      if (enabled.size === 0) {
        return { skipped: 'off' };
      }
      // The rate limit of panel-triggered checks counts real passes only, not the cheap "off" answers above.
      lastRunAt = now();
      passes++;
      if (!orca.host.has?.('workspace.list')) {
        return { skipped: 'no_host_method' };
      }
      const listed = await orca.host.call('workspace.list', {});
      const byId = new Map((listed?.workspaces ?? []).map((w) => [w.id, w]));
      const { connections: all } = await connections.list();
      const run = { targets: new Map(), fetched: new Map(), results: new Map(), inspected: 0, loggedUnsafe: false };
      const changed = [];
      let truncated = false;
      git.missing = false;
      for (const conn of all) {
        const { items: allLinked } = await links.list({ connectionId: conn.id });
        // The start moves on by one cap's worth every pass, so the cap on worktrees per pass never starves the same tail.
        const turn = allLinked.length ? ((passes - 1) * MAX_WORKSPACES_PER_RUN) % allLinked.length : 0;
        const linked = [...allLinked.slice(turn), ...allLinked.slice(0, turn)];
        const existing = await update(conn.id, (items) => {
          // A removed link takes its record with it (so a re-link can be proposed again).
          const kept = items.filter((r) => allLinked.some((l) => sameItem(l, r)));
          return { items: kept.length === items.length ? undefined : kept, value: kept };
        });
        for (const link of linked) {
          if (git.missing || existing.some((r) => sameItem(r, link))) {
            continue;
          }
          const ws = byId.get(link.workspaceId);
          if (!ws) {
            continue;
          }
          if (!run.results.has(ws.id)) {
            if (run.inspected >= MAX_WORKSPACES_PER_RUN) {
              truncated = true;
              continue;
            }
            run.inspected++;
            run.results.set(
              ws.id,
              await inspect(ws, enabled, run).catch((e) => {
                log(`check failed: ${e?.message || e}`);
                return null;
              }),
            );
            if (git.missing) {
              log('git is not available, no proposals');
            }
          }
          const found = run.results.get(ws.id);
          if (!found) {
            continue;
          }
          const added = await update(conn.id, (items) => {
            if (items.some((r) => sameItem(r, link))) {
              return { value: false };
            }
            const t = now();
            return {
              items: [...items, { ...link, ...found, status: 'pending', at: t, updatedAt: t }].slice(-MAX_ITEMS),
              value: true,
            };
          });
          if (added && !changed.includes(conn.id)) {
            changed.push(conn.id);
          }
        }
      }
      if (truncated) {
        log(`more than ${MAX_WORKSPACES_PER_RUN} worktrees to check, the rest waits for the next pass`);
      }
      if (changed.length) {
        post(changed);
      }
      return { added: changed.length };
    } finally {
      running = false;
      // The switch was turned on while a pass was running: that pass may have read the old switches.
      if (rerun) {
        rerun = false;
        runInBackground();
      }
    }
  }

  const failed = (e) => log(`run failed: ${e?.message || e}`);

  // Background pass whose promise `idle()` can wait for.
  function runInBackground() {
    const mine = runOnce()
      .catch(failed)
      .finally(() => {
        // A pass started from the end of this one has replaced `inflight` already.
        if (inflight === mine) {
          inflight = null;
        }
      });
    inflight = mine;
  }

  /**
   * Panel-triggered check: starts a pass in the background (a pass may include a fetch), not more often than MIN_GAP_MS; `force`
   * (the user just switched a repository on) skips the rate limit and, if a pass is running, asks for another one right after it.
   */
  function checkSoon({ force = false } = {}) {
    if (running) {
      rerun ||= force;
      return { started: false };
    }
    if (!force && now() - lastRunAt < MIN_GAP_MS) {
      return { started: false };
    }
    runInBackground();
    return { started: true };
  }

  /** Resolves when no background pass is running (tests, shutdown). */
  const idle = async () => {
    while (inflight) {
      await inflight;
    }
  };

  let timer = null;
  let first = null;
  function start() {
    stop();
    first = setTimeout(() => {
      runOnce().catch(failed);
      timer = setInterval(() => runOnce().catch(failed), intervalMs);
      timer.unref?.();
    }, firstDelayMs);
    first.unref?.();
  }
  function stop() {
    clearTimeout(first);
    clearInterval(timer);
    first = timer = null;
  }

  // ----- proposals for the panel -----

  const offerable = (r, t) => r.status === 'pending' || (r.status === 'resolving' && t - r.updatedAt >= CLAIM_STALE_MS);

  /** merge.pending { connectionId } → { items }: proposals still open, whose link exists and whose repository is still switched on. */
  async function pending(input) {
    const connectionId = checkConnectionId(input?.connectionId);
    const [enabled, { items: linked }] = await Promise.all([readSwitches(), links.list({ connectionId })]);
    const t = now();
    const items = await update(connectionId, (all) => {
      const kept = all.filter((r) => linked.some((l) => sameItem(l, r)));
      return { items: kept.length === all.length ? undefined : kept, value: kept };
    });
    return { items: items.filter((r) => offerable(r, t) && r.repos.some((k) => enabled.has(k))).map(ofItem) };
  }

  const setStatus = (connectionId, target, status) =>
    update(connectionId, (items) => ({
      items: items.map((r) => (sameItem(r, target) ? { ...r, status, updatedAt: now() } : r)),
      value: null,
    }));

  async function dismiss(input) {
    const target = parseTarget(input);
    const found = await update(target.connectionId, (items) => {
      const r = items.find((x) => sameItem(x, target));
      if (!r || !offerable(r, now())) {
        return { value: false };
      }
      return { items: items.map((x) => (x === r ? { ...r, status: 'dismissed', updatedAt: now() } : x)), value: true };
    });
    if (!found) {
      throw new SentryError('No open proposal for this issue', { errorCode: 'merge_not_found' });
    }
    post([target.connectionId]);
    return { items: (await pending({ connectionId: target.connectionId })).items };
  }

  // ----- the click: the only place that writes to Sentry -----

  async function retrying(fn) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (e) {
        const retryable = e?.status === 429 || e?.status >= 500;
        if (!retryable || attempt >= RETRY_DELAYS_MS.length) {
          throw e;
        }
        let delay = RETRY_DELAYS_MS[attempt];
        if (e.status === 429 && e.resetAt > now()) {
          delay = Math.min(Math.max(delay, e.resetAt - now()), MAX_RETRY_WAIT_MS);
        }
        await sleep(delay);
      }
    }
  }

  // Built only from values this module validated (branch, target ref, commit id): no Sentry text. A squash or rebase merge has no
  // merge commit we could name, so then the sha is only where the target was when the merge was noticed.
  const commentText = (r) =>
    r.kind === 'tree'
      ? `Resolved from Orca: branch ${r.branch} was merged into ${r.target} (squash or rebase; ${r.target} at ${r.commit}).`
      : `Resolved from Orca: branch ${r.branch} was merged into ${r.target} (commit ${r.commit}).`;

  async function resolveIssue(conn, r) {
    const cur = (await retrying(() => request(conn, orgPath(conn.org, `issues/${r.issueId}/`)))).data;
    // Someone else already changed it: do nothing and say so.
    if (cur?.status !== 'unresolved') {
      return { outcome: 'not_unresolved', status: typeof cur?.status === 'string' ? cur.status.slice(0, 40) : '' };
    }
    const projectId = String(cur?.project?.id ?? '');
    let inNextRelease = false;
    if (ISSUE_ID.test(projectId)) {
      try {
        const rel = await retrying(() =>
          request(conn, orgPath(conn.org, 'releases/'), { query: { project: projectId, per_page: 1 } }),
        );
        inNextRelease = Array.isArray(rel.data) && rel.data.length > 0;
      } catch (e) {
        // Without the release lookup the issue is resolved plainly, which is what Resolve does.
        log(`release lookup failed: ${e?.message || e}`);
      }
    }
    const put = (withRelease) =>
      retrying(() =>
        actions.update({
          connectionId: conn.id,
          ids: [r.issueId],
          patch: { status: 'resolved', ...(withRelease ? { statusDetails: { inNextRelease: true } } : {}) },
        }),
      );
    let updated;
    try {
      updated = await put(inNextRelease);
    } catch (e) {
      // 400 usually means the project has no release to resolve into: once more without it.
      if (!inNextRelease || e?.status !== 400) {
        throw e;
      }
      inNextRelease = false;
      updated = await put(false);
    }
    let commented = true;
    try {
      await retrying(() =>
        request(conn, orgPath(conn.org, `issues/${r.issueId}/notes/`), {
          method: 'POST',
          body: { text: commentText(r) },
        }),
      );
    } catch (e) {
      commented = false;
      log(`comment failed: ${e?.message || e}`);
    }
    return { outcome: 'resolved', inNextRelease, commented, issue: updated?.updated?.[0] ?? null };
  }

  /** merge.resolve { connectionId, issueId, workspaceId }: runs only from the panel's button; the timer never reaches it. */
  async function resolve(input) {
    const target = parseTarget(input);
    const { items: linked } = await links.list({ connectionId: target.connectionId });
    const enabled = await readSwitches();
    const claimed = await update(target.connectionId, (items) => {
      const r = items.find((x) => sameItem(x, target));
      if (!r || !offerable(r, now()) || !linked.some((l) => sameItem(l, r)) || !r.repos.some((k) => enabled.has(k))) {
        return { value: null };
      }
      return { items: items.map((x) => (x === r ? { ...r, status: 'resolving', updatedAt: now() } : x)), value: r };
    });
    if (!claimed) {
      throw new SentryError('No open proposal for this issue', { errorCode: 'merge_not_found' });
    }
    let out;
    try {
      out = await resolveIssue(await connections.resolveConnection({ connectionId: target.connectionId }), claimed);
    } catch (e) {
      // A refusal is final for this click, but the proposal stays: the user may press the button again.
      await setStatus(target.connectionId, target, 'pending').catch(failed);
      throw e;
    }
    await setStatus(target.connectionId, target, 'done');
    post([target.connectionId]);
    return out;
  }

  return { start, stop, runOnce, checkSoon, idle, pending, dismiss, resolve, autoclose };
}

/** Registers autoclose.get/set and merge.pending/check/resolve/dismiss; `deps`: { links, actions }. */
export function registerMergeWatch(orca, handle, connections, deps) {
  const w = createMergeWatch(orca, connections, deps);
  handle(REQUESTS.autocloseGet, () => w.autoclose.get());
  handle(REQUESTS.autocloseSet, (input) => w.autoclose.set(input));
  handle(REQUESTS.mergePending, (input) => w.pending(input));
  handle(REQUESTS.mergeCheck, () => w.checkSoon());
  handle(REQUESTS.mergeResolve, (input) => w.resolve(input));
  handle(REQUESTS.mergeDismiss, (input) => w.dismiss(input));
  return w;
}
