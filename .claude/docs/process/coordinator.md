# Coordinator: rules for running tasks

The coordinator is the session that runs tickets: planning, formulation, launching workers,
review, and acceptance. Formulation and lifecycle — [linear.md](linear.md); workspaces —
[workspaces.md](workspaces.md); commits and merges — [commits.md](commits.md); helper
roles — [../team.md](../team.md); the delivery cycle — [../delivery.md](../delivery.md).
There are no launch/handover/acceptance scripts here yet (like `scripts/agent/*` in Platform) —
the rituals are performed by the checklists `.claude/commands/{start,finish,accept}.md`;
automating them is a separate ticket, once the process settles.

## 1. Minimum ceremony

- A ticket — only on a direct command from the owner after full agreement
  ([linear.md](linear.md)); no orchestrations or artifacts around discussions.
  Before every action: does the owner or the procedure need this?
- While the owner is discussing/clarifying the plan — **do not work** (files, commits, tickets):
  only answer and clarify; start — on an explicit "launch N". Discussion ≠ start.
- Research — in-session Agent calls without workspaces ([workspaces.md](workspaces.md)).
- A small code edit or an explicit "do it yourself" from the owner — straight in the main tree, without a
  workspace; in the report note that the edit was made without a workspace and why. The
  `guard-edit` hook blocks code in main — the owner lifts it (`ORCA_SENTRY_HOOKS=off`),
  the coordinator does not bypass the hook.

## 2. Workers

### 2.0. Launch (a checklist, until there is a script)

1. Duplicates (§2.6). 2. `orca worktree create --linear-issue ORC-N --setup skip
--base-branch main` (without `--agent`: the agent starts after the brief). 3. Statuses:
card `in-progress`, ticket In Progress (`orca linear status set ORC-N --to "In
Progress"`); the parent epic from Todo/Backlog → In Progress on the first child.
4. The brief per [../../templates/brief.md](../../templates/brief.md) → `.claude/BRIEF.md`
of the workspace (in `.gitignore`). 5. Terminal: `orca terminal create --worktree path:<path>
--title "агент: ORC-N" --command "claude --permission-mode auto [--model
'<id>']"` → `orca terminal wait --for tui-idle` → the prompt `orca terminal send --enter`
("read .claude/BRIEF.md and start"). 6. Monitoring (§2.2) — a launch without it is not
complete.

The worker's permission mode is `auto` (the owner's decision of 2026-12-17, replaces `acceptEdits`
of 2026-12-16: that one stopped workers at the very first command with an environment variable,
with up to an hour of idle). The auto-mode classifier lets safe things through itself and asks about
risky ones; the allow list of `.claude/settings.json` applies. Do not use `bypassPermissions`. The mode is set by a command
flag (Claude Code's settings do not apply `permissions.defaultMode`). Dialogs
are handled by the owner, the coordinator does not click approvals; a frequent recurring request is
a candidate for the allow list via a ticket/a settings edit on the owner's word.

### 2.1. Brief (mandatory skeleton)

The brief must explicitly list: the scope (which files to touch, which NOT to touch),
"do not commit", the full gate and the targeted checks, whether `orca plugin dev
load` is allowed (one dev folder per key — [workspaces.md](workspaces.md)), the report format.
When forbidding the worker an action, say who will do it and when; **do not promise
anything unverified**. Role additions — [../team.md](../team.md).

### 2.2. Monitoring — a mandatory launch step

After launching workers, the coordinator runs the observation personally — the owner does not nudge
the coordinator for statuses.

- Right after launch — a background `orca terminal wait --terminal <handle> --for
  tui-idle --timeout-ms 570000` for each worker **and** a session cron (CronCreate,
  3–5 min): orchestration inbox + `git diff --stat` of the workspaces + the main reflog.
- Read the wait result by `wait.satisfied`: `false` → rearm; send commands to the agent
  only on `true`. `tui-idle` also fires on a permission dialog — on waking up check the state
  (card, ticket, diff, `terminal read`).
- Between waits — `orca orchestration check --peek/--unread`; once a batch is processed
  — ack `--ack <delivery_id>`. `check` consumes the queue; history — `orca
  orchestration inbox --full`. Ticket comments — only `orca linear issue
  ORC-N --comments --json` (`--full` does not include them).
- Workers' reports do not reach the coordinator's chat session (the structured-chat
  mailbox is different): the source of truth is the ticket comment and the growth of the workspace
  transcript (`~/Library/Application Support/orca/claude-profiles/<profile>/home/projects/
  -<path-of-the-workspace-working-folder>/*.jsonl`; the folder name is the workspace path with `-` in place of `/`).
- Waking up after an idle: first restore the picture (check, worktree/linear
  lists), then act.

### 2.3. Choosing and changing the worker's model

- Before each launch — ask the owner with a picker (AskUserQuestion) from the available
  models; a model named directly in the launch command needs no repeated question.
- In orca `--model` takes only a full id (`office/claude-code-fast`); a bare name does not
  resolve.
- Changing the model of a running worker — on the fly: `orca terminal send --terminal
  <handle> --text "/model <model>" --enter`, not stop/recreate.

### 2.4. Delivering updates to the worker

Two layers: the operative one — `orca terminal send --terminal <handle> --text "…" --enter`
(check with `terminal read`: the text must appear as a user turn); the durable one
— a comment in the ticket (source of truth, survives compactions). `orca orchestration
send` to a terminal worker lands in the mailbox but does not wake it by itself —
only with a separate typed prompt "read the mailbox".

### 2.5. Tab titles

Coordinator: `Куратор: ORC-N` (its own subordinate tickets joined with `·`, Done drops out,
empty — `Куратор: —`). Agent: `агент: ORC-N`. **Your own handle — only by two
independent sources**: `cliProvenance.callerTerminalHandle` of your own workspace from
`orca worktree list --json` and `to_handle` of an incoming worker report; if they match —
rename, on a single sign — do not touch (several sessions in one
main tree look the same). If you overwrote someone else's — erase it (`--title ""`) and report.

### 2.6. Before launching a worker: duplicate check

1. `orca worktree list` — all hosts and parents, by `linkedIssue`/name/branch with `orc-N`;
2. `orca terminal list`; 3. `git fetch` and `git branch -a | grep -i orc-N`;
4. the ticket's status and comments (In Progress / someone else's assignee = taken).
A duplicate found — do not launch, ask the owner; do not close someone else's worker.

## 3. Accepting the worker's work

**Precondition: the main tree is clean** (`git status --short` is empty). A dirty tree =
someone else's work: do not merge, report to the owner and ask with a picker: wait for the commit or
`stash -u` → acceptance → `stash pop` (with a warning if a live session
is working in the tree); without the owner's choice do not stash and do not commit for them.

### 3.1. Review

Order: (1) a static review of the diff on the merits, checked against the ticket's checklist;
(2) contract spots (manifest, `panels.handle` handler names, panel
response formats, capabilities) deeper than the surface; (3) a solo run of the affected tests +
`orca plugin validate` in the workspace; (4) the verdict. The agent's self-checks are not
proof: re-verify independently.

A diff wider than the ticket — **first read the worker's transcript**: the owner often gives
decisions right in its terminal (AskUserQuestion) — they land neither in the ticket nor
in the report. Check "confirmed by the owner" the same way, do not reject it out of hand.

Base freshness: "losses" against main may turn out to be a stale base — `git rebase main`
in the workspace before the review.

### 3.2. Merge and gate

Rebase the branch onto main → `git merge --ff-only` into the main tree → `node tools/build.mjs` in the main tree (the panel pages are not in git: after a merge/branch switch they are missing or stale — the owner's dev plugin would be left without a panel) → the gate in the main tree
([../verification.md](../verification.md): build, tests, validate; smoke in a live
Orca — if the ticket changed the UI or the manifest) → a red gate: `git reset --hard
<preMerge>` **only if the tree was clean**, otherwise fix in the workspace.
The built `panel/*.html` are part of the commit; a divergence from the sources is caught by the gate
(`git diff --exit-code` after build).

### 3.3. Closing: acceptance = one step

After acceptance — ticket Done (`orca linear status set ORC-N --to Done`), silencing the
session (`orca terminal send` farewell → `orca terminal close --worktree path:<path>
--all`), `orca plugin dev unload` of the workspace (if it was loaded) and `orca worktree rm
--force` — **in one step**. The owner uses the plugin as a dev load from main
(decision of 2026-12-17: installing from a folder is impossible with `node_modules` inside — pitfalls);
there is one dev folder per key, a worker's smoke seizes it — after closing, restore
`orca plugin dev load <main> --approve <fp>`. Confirmation with the owner — at the moment of acceptance by a report (the diff
is reviewed, the gate is green, merge, Done). A report to the owner — only on the outcome of
verification, not on the fact of a Done notification. The worker's REPORT.md is not committed. An in-process
subagent (Agent tool) on completion — silence with a shutdown_request via SendMessage.

## 4. Main: merges, pushes, tags, the plugin release

- The coordinator does the merge into main personally, without asking; the gate before and after.
- **A push to origin — only on the owner's word; a semver tag is made by CI, never by hand** (ORC-57). A tag = a plugin release:
  the push of `main` with the version commit starts it, `release.yml` tags after the checks.
  Tickets do not touch the version in `orca-plugin.json`: each ticket puts a changeset
  `.changeset/<slug>.md` (format and levels — `.changeset/README.md`, model —
  [../decisions/0002-release-model.md](../decisions/0002-release-model.md)); the release —
  `node tools/release.mjs` (applies changesets: version bump, `CHANGELOG.md`, deletion of the
  files) → the version commit `release: vX.Y.Z`; **the panel build does not go into `main`** — a separate release
  commit under the tag `vX.Y.Z`, made by CI. Locally one call of `node tools/release.mjs --git` (clean tree, branch main; without
  push) makes the version commit and runs the preflight on a trial commit, no tag. The owner's word covers the push of `main` only
  (`git push origin main`); `orca plugin release-entry .` on the tag (after CI) prints the entry for the catalog.
- The release order, the pre-tag checks and the listing check — [release-checklist.md](release-checklist.md); a wrong version in the
  listing — do not move the tag, ask the owner.
- At acceptance (§3) check that the ticket's diff contains a changeset and that its text is in English; if not — return to the worker
  or add it yourself at the merge (note it in the completion comment).
- Someone else's uncommitted WIP in main — §3.

## 5. Multi-coordination and parallelism

- Several coordinator sessions on a repo do not intrude on each other's acceptances; mutual
  notifications `orca orchestration send --to run:<other-run>` on a push to origin and on
  scope overlap. Delivery requires confirmation (ack or `terminal read`).
- Parallelism: at most 2 tasks at a time; research — up to 2 on top. The main
  shared files of the project are `panel/app.js` and `worker/main.mjs`: two tickets editing one
  of them go sequentially, not in parallel.
- The coordinator does not implement tickets: "take into work" = delegate to a fresh agent.
- A duplicate ticket — status Duplicate + a `duplicate-of` relation, not Canceled.
- A write command rejected by the permission classifier 2–3 times in a row → stop and a short
  report to the owner (what blocks, what can be done by hand), not a loop.

## 6. Technical decisions: libraries and new packages

The plugin is deliberately dependency-free (guardrail 1): UI on plain JS, the worker on Node
built-in modules. If a task requires a mature library (a virtual list,
stack trace highlighting), study 1–3 options, compare them (weight, inlining into a single HTML for the
web client, license), give a recommendation **in the ticket**; **a new package — only after
the owner's approval**, vendored into `panel/vendor/` and inlined by the build.

## 7. Agent configuration (.claude/)

- `.claude/settings.json` — **shared**, committed: allow rules of the gate and read-only
  git/orca, PreToolUse hooks. Extended only on the owner's explicit decision.
- `.claude/settings.local.json` — **local only** (in `.gitignore`).
- Rules — in CLAUDE.md (briefly) and in the repo docs (details), not in settings.

### 7.1. Hooks — mechanical bans

PreToolUse hooks in `.claude/settings.json`, scripts `.claude/hooks/*.mjs` (Node,
decisions are pure functions, tests — `hooks.test.mjs`):

- `guard-edit.mjs` (Edit/Write/NotebookEdit): in the main tree only
  `.claude/**/*.md`, `README.md`, `AGENTS.md`, `CLAUDE.md` are allowed; in an orca workspace
  (git-dir in `.git/worktrees/*`) — no restrictions.
- `guard-bash.mjs` (Bash): `git commit` with `Co-Authored-By` — deny; `orca worktree
  create` without `--base-branch main` — deny.
- `.claude/agents/{researcher,analyst,architect}.md` — subagents without Edit/Write and with a
  read-only Bash allowlist (`guard-agent-bash.mjs`). Launched via the Agent tool (`subagent_type`).

The owner's switch: `ORCA_SENTRY_HOOKS=off` in env — our hooks silently pass;
the full one — `"disableAllHooks": true` in `settings.local.json`. Hooks do not replace the brief and
the review — they are the last line of defense against repeats.

## 8. Memory: personal vs repo

The owner's memory (`memory/` of the Claude profile) holds **personal preferences and pointers**;
process rules — only in the repo, in [process/](README.md). If a duplicate diverges —
the repo is the source of truth; memory compaction is done by the coordinator.
