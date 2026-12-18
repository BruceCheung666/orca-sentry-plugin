# Linear: working with tickets

The CLI is `orca linear` (the `orca-linear` skill). Here: where tasks live, ticket formulation,
lifecycle, markup, CLI quirks. Description template — [../../templates/ticket.md](../../templates/ticket.md);
roles — [coordinator.md](coordinator.md), [worker.md](worker.md).

## Where tasks live

- The only tracker is **Linear**: workspace LSD Inc., team **`ORC`** ("Orca
  Plugins"), project **"Orca Sentry Plugin"** (created by the owner on 2026-12-16;
  https://linear.app/lsd-inc/project/orca-sentry-plugin-e79c1848fba4). Tickets `ORC-N`.
- The workspace/branch name and the commit scope — `orc-N` ([commits.md](commits.md)).
- States of team ORC: Backlog · Todo · In Progress · In Review · Done · Canceled ·
  Duplicate · Postponed · Blocked (`orca linear team states --team ORC`).
- Other teams of the workspace (`LSDPL` Platform, `LSDGM` Git mobile) are not ours; the plugin's
  tickets live only in the project "Orca Sentry Plugin" of team ORC. Neighboring plugins
  (gitlab-ci, jsonc, plist) get their own projects in the same team when they appear.
- There are **no** local task files: a new task becomes a ticket, not a file.

## Assignee is mandatory

Every ticket has an assignee: on creation always `--assignee me` (it resolves to the
connected account). Do not hardcode a user id in the docs. After creation — a
visible check of the assignee.

## Ticket formulation

**Principle.** The ticket is read by a machine executor: the formulation is compact for the agent
(unambiguous, verifiable criteria, explicit boundaries) and scannable for a human
(a fixed skeleton, short sections). One ticket = one executable outcome —
one agent session. Project rules (gate, commit ban) are not duplicated in the ticket.

**Description sections** — `+++ ###` collapsers, the order is fixed: Goal →
Problem/Context → Scope (allowed to touch) → FORBIDDEN to touch → Out of scope
(opt.) → Acceptance criteria → Work order (opt.) → Contracts (opt.) → Links →
Overlaps. Instructions per section — in the [template](../../templates/ticket.md).
Criteria — a flat checklist of 3–10 verifiable statements, epithets are forbidden.

**Capacity discipline.** A section is 3–7 lines, one meaning — one line.
A section that has grown is a decomposition signal; criteria > ~10 lines — two tickets.

**Slicing — for the coordinator.** Only tasks with independent scopes run in parallel
(in this project almost everything converges on `panel/app.js` and `worker/main.mjs`
— sequential by default). Contracts of parallel tasks (handler names,
response formats) are frozen in the text before the start.

**Antipatterns:** a vague goal; hidden knowledge; scope in comments;
unverifiable criteria; "and if there's time left, Z"; soft priorities;
a ticket-sheet full of code; an implementation recipe instead of an outcome.

## Lifecycle

- **A ticket is created only after full agreement**: the coordinator first
  asks whether a ticket is needed and clarifies the details; when the owner has said "that's all" —
  creates it and asks "when to launch". Launch — only on an explicit "launch N".
- **Tasks are picked vertically on the board**: within a priority top to bottom, by the
  queue from the last delivery review ([../delivery.md](../delivery.md)).
- **Dependencies are mandatory**: a ticket does not start until its dependencies are Done.
- **Titles** — the goal of the task, an action or a problem; plan service words ("phase",
  "stage", "step") are forbidden. Part of a big plan → the plan lives in the parent epic
  in the form "problem / solution / plan" with links to the children; the children keep only
  their own goal. Plan numbers — only in the epic, not in titles.
- **Epics — only from live work**: retro-grouping of Done tickets is not done.
- **The epic's status follows its children**: the first child in progress → the epic is In Progress
  (set by the coordinator on launch); it closes when all children are Done.
- **Statuses:** "in progress" — only from Backlog/Todo; do not touch `started`/`completed`/`canceled`.
  Completion — **exactly one** completion comment. Done is set by the
  coordinator after the review.
- The agent's report lives in the ticket (a comment), not in repo files and not in chat.

## Markup

Linear renders the description and comments as markdown, a single line break is a
hard break.

- **One paragraph — one long line**: the renderer wraps by itself.
- **No H1 duplicate** of the title in the description.
- **Every section is in a collapser**: `+++ ### Section` … a bare `+++`. The closer **without
  backticks**; write it right after the opener, the content goes between (Linear "closes" unclosed
  ones by appending to the end). HTML `<details>` is not parsed.
- **Links are native relations**: `orca linear relation add <id> --related <id> --type
  blocks|blocked-by|related|duplicate-of`; do not write text bullets "Dependencies";
  set relations proactively on creation and review.
- **Do not leave bare URLs** (Linear auto-links, appending `http://`): a domain with
  a path — as text.
- Code — in fenced blocks; inline code — only short tokens.
- **Status Blocked** — an open ticket with a blocks relation from a non-Done ticket;
  there is no auto-switch — sync manually.
- **Completion comment: the gist first, the reasoning collapsed**: the first paragraph —
  what was done and the gate result; details — in the collapser `+++ ### Details`.

## Readback — reread after writing

- Before publishing, check the structure in the file (paired collapsers, closed
  fenced blocks): there is no editing/deleting comments via the CLI.
- After publishing — `orca linear issue ORC-N --json` (the description is
  `.result.issue.description`); `linear_write_unconfirmed` is usually false — the write
  was applied, retries overwrite each other.
- Verify a comment — **never by a repeated `comment add`**: a duplicate cannot be deleted.
- `--body-file` — a file in your own workspace's `.tmp/`, not in the shared `/tmp` (another session may
  overwrite it, and a path outside the workspace triggers a permission dialog).

## CLI quirks

- Comment: `orca linear comment add <ID> --body-file <path>`; an apostrophe inside
  `--body '…'` breaks the string — body only via a file. There are no edit/delete commands.
- Status: `orca linear status set <ID> --to "In Review"` — the exact state name.
- Creation: `orca linear create --team ORC --project "Orca Sentry Plugin" --assignee
  me --title … --body-file …`; editing fields — `orca linear save-issue <ID> --priority …`
  (there is no `update` command).
- Parent: `create --parent` silently does not set the link — `orca linear save-issue <id>
  --parent-id ORC-N`; verify with `orca linear issue <parent> --children --json`.
- Check relations in the payload by grepping identifiers in `--full --json`; an empty
  label does not mean there are no links. Children by parent — `orca linear list-issues
  --team ORC --parent-id <UUID>` (UUID only).
- Comments — only with an explicit `--comments`.
- Duplicate — Duplicate + a mandatory `duplicate-of` relation.
- The Linear key is a secret, only via env; direct GraphQL does not work from this network —
  only orca.

## Pause / resume

A pause by the owner's decision: partial code goes into `git stash` with a clear
name; in the ticket — "what is in the stash" and "how to resume". Resuming — only on the
owner's command.
