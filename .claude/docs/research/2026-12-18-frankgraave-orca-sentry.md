# Research 2026-12-18 — the community plugin `frankgraave/orca-sentry` (v0.1.4)

A snapshot on the date above, made on the owner's request. Subject: another unofficial Sentry plugin for Orca
([repo](https://github.com/frankgraave/orca-sentry), [listing](https://orca.dev/plugins/frankgraave/orca-sentry), MIT,
created 2026-12-02, tags `v0.1.0`…`v0.1.4`). Goal: compare it with ours and collect ideas. Nothing here is copied from its code;
these are facts and ideas only.

**Source caveat.** The repository was read through WebFetch of `raw.githubusercontent.com` (a small model summarised the files,
so line numbers and details are approximate); its 107 KB spec `docs/spec/v1.md` and `src/agent-markdown.ts` were not read; the
issues #44, #81, #82, #83 were read from GitHub pages, not via the API. Facts about Orca itself come from the manifest schema
(`stablyai/orca`, `docs/schemas/plugins/orca-plugin.v2.schema.json`) and the local `orca-host.d.ts`.

## Summary

The competitor bets on the loop "issue → worktree with an agent → automatic resolve after the merge" and gives agents an MCP
server. It supports sentry.io only (self-hosted was dropped from its v1), has a smaller action set and no full-screen tab.
We are stronger in issue analysis, Sentry-style actions, several connections, self-hosted ≥ 24.x, filters, notifications and the
Russian locale. Worth borrowing as ideas: Fix in worktree, linking an issue to a worktree, an MCP broker, resolve-on-merge, Undo,
and the listing polish. All of it is doable without npm dependencies (a thin stdio JSON-RPC server of our own instead of an MCP SDK).

## Comparison

| Area | Theirs | Ours |
|---|---|---|
| Screens | Sidebar panel (`ui: components`), tabs Inbox / Mine / Linked / All; issue screen: Trace, Steps, Info, Activity; no full-screen tab | Sidebar (HTML) and a full-screen tab via the `Sentry.sentry` marker; issue card with event graph, tag distribution, trace, breadcrumbs, request/contexts, event navigation |
| List filters | Fixed queries (Inbox `is:unresolved is:unassigned substatus:[new,regressed,escalating]`, Mine, All); local 24 h Skip | Free Sentry search, project, environment, period, sorting, pagination |
| Actions | Resolve, Archive (until escalating), Take (assign to me), comment; each has Undo, then the next issue opens | Resolve (also in next release), Unresolve, Archive (3 modes), Assign (member / team / me), Bookmark, Mark as seen; actions without the needed scope are disabled with a hint; no Undo |
| Connections | sentry.io only (any region, detected from the organisation list); token needs `org:read`, `project:read`, `event:read`, `event:write`; kept in `secrets` | sentry.io and self-hosted ≥ 24.x, several connections, token scope check |
| Notifications | No `notifications:show`; signals through the status bar (token rejected, "regressed", on-merge banner) | Native Orca notifications and a "N new" badge, polled every 3 minutes, setting all/off |
| Languages | English only | English and Russian |
| Fix in worktree | Yes | No |
| On merge → resolve | Yes | No |
| Repo ↔ Sentry project mapping | Yes (automatic) | No (the project is chosen by a filter) |
| MCP | Yes | No |
| Listing | Cover + 5 screenshots, topic `orca-plugin`, tag `vX.Y.Z` | Cover + 5 screenshots (light and dark), topic `orca-plugin` |

## What they do (facts)

**Fix in worktree.** A form: worktree name (default `sentry/<shortid>-<slug>`), agent (Claude Code, Codex or none), an editable
prompt. One `workspace.create` call with `{projectId, name, agent, prompt, open: true}` creates the worktree and launches the agent
(`orca-host.d.ts`: `workspace.create` launches the agent itself). Capabilities used: `workspace:create`, `agent:launch`,
`workspace:read`, `workspace:write`. The prompt comes from a template with seven placeholders (short id, title, url, location,
reason, events, release); empty lines are dropped. Values go into the prompt unescaped — untrusted Sentry text (our guardrail 5
would need sanitising: trimming, no line breaks or control characters, an "untrusted data" label). Not available over SSH.
A link `worktree:<id>` → `{connectionId, issueId, shortId, projectId, …}` is stored after creation.

**On merge → resolve.** No Orca merge event is used: a timer (about every 10 minutes) runs `git fetch` and decides "merged" with
`merge-base --is-ancestor` plus `merge-tree --write-tree` (a tree equal to the target's tree means the change is already inside, so
squash merges are caught). Orca events `workspace.removed` / `workspace.changed` trigger a check. Sentry calls: GET the issue,
GET the project's latest release, PUT `status: resolved` (+ `inNextRelease` when a release exists, retry on 400), POST a comment,
Undo = PUT `unresolved` + comment. Idempotent (one run per worktree, state saved before and after), modes per repository
(Resolve in next release / Resolve / Off). Security note: their git helper passes refs without `--`.

**Repo ↔ project mapping.** Remotes are read from the git config file (no git process). Sentry endpoints:
`organizations/{org}/repos/`, `…/code-mappings/`, `…/projects/` and the old `projects/{org}/{slug}/repo/` (not org-scoped, which
conflicts with our guardrail 3). States: mapped (auto / manual), suggested, not mapped, not using Sentry.

**MCP.** The manifest contributes `contributes.mcpServers[]` (schema since Orca 1.4.276, at most 16 entries): `name`, `command` +
`args` + `env` (local stdio) or `url` (remote Streamable HTTP); extra fields are forbidden; the schema says `env` must hold
"nothing secret". Theirs is `npx -y @frankgraave/sentry-for-orca-mcp@<pinned>` — a thin stdio proxy (one runtime dependency, the
MCP SDK) with no tokens. The plugin worker listens on a Unix socket under `~/.sentry-for-orca/run/` (directory 0700, socket and
rendezvous json 0600; the only protection is file permissions); the proxy finds the live worker by pid, forwards `hello`,
`knows(cwd)`, `call(tool, args, cwd)` (JSON lines, 1 MiB limit, 2 s connect and 60 s call timeouts) and maps `cwd` to a worktree
through `workspace.list`. Eight tools: `sentry_status`, `linked_issues`, `get_issue`, `search_issues`, `list_events`, `link_issue`,
`unlink_issue`, `add_comment`. Resolve, archive and assign are deliberately not given to agents. The schema ties `mcpServers` to no
capability; whether the user gets a separate consent for it, and whether relative paths in `command`/`args` are resolved from the
plugin root, is not stated (to be checked on a live Orca).

**Manifest.** `manifestVersion 2`, `trusted-worker`, `pluginApi 1`, `engines.orca >=1.4.276`, TypeScript worker and a components
panel; six capabilities (`workspace:read/write/create`, `agent:launch`, `storage:own`, `secrets:own`); no `notifications:show`,
no `settings:own`. The README explains each capability and has a Privacy section listing the hosts contacted.

**Listing process (issues #44, #81–#83).** The community catalog is generated: no catalog PR; a public repository, a v2 manifest at
the root, a licence (the first release was rejected for lacking one), the `orca-plugin` topic and a `vX.Y.Z` tag are enough;
orca.dev indexes about every 30 minutes, first seen version wins. Images: cover 16:10, at least 800×500, ≤ 1024 KB; screenshots at
least 1280×800, ≤ 1536 KB each, up to 6, ≤ 8 MB in total, fictional data only, the word "Unofficial" on the cover. Their release
workflow is manual with a dry run (validation with warnings as errors, tests) before the real one; screenshots are regenerated by
one script through `orca plugin shot --scenario`.

## Ideas for us

Fits our guardrails (no runtime dependencies, tokens only in `orca.secrets`, minimal capabilities, org-scoped API, Sentry text is
untrusted): all of the ideas below. Conflicts and conditions:

- Guardrail 3: do not use `projects/{org}/{slug}/repo/`; `repos` + `code-mappings` + `projects` should be enough (self-hosted ≥ 24
  availability to be verified); otherwise a separate "no org analogue" exception.
- Guardrail 4: Fix in worktree and resolve-on-merge need `workspace:create` and `agent:launch` (each requires the user's consent on
  install) — a justification in the ticket and the owner's approval.
- Guardrail 5: the agent prompt and the MCP tool output carry untrusted Sentry text — a shared sanitising layer first.
- Guardrail 1: no MCP SDK and no TypeScript bundling; our own stdio JSON-RPC (`initialize`, `tools/list`, `tools/call`, about 150
  lines on plain Node) plus a socket broker on `node:net`.
- Guardrail 2: the token stays in the worker only, the MCP proxy never receives it; never pass a token through `env`.
- A 0600 Unix socket protects only against other OS users: any process of the same user could call the tools, acceptable for
  read-only tools; write tools need a separate owner decision.
- Delivering the MCP server: (A) `command: node` with a path inside the plugin — works only if Orca resolves the path from the
  plugin root (unknown); (B) our own zero-dependency npm package via `npx` — reliable paths but a publishing process and a network
  dependency; (C) `url` of a local HTTP port — poor fit (fixed port, no local authentication). A short spike must settle this first.

Candidate tickets (created in Linear as Backlog; sizes S/M/L): a shared sanitising layer for agent text (S); repo ↔ project
mapping (M); issue ↔ worktree link (M); Fix in worktree (M); resolve-on-merge (L, depends on mapping and link); MCP spike (S–M)
then a read-only MCP broker (L); Undo for actions and a local Skip (S–M); a listing/release checklist (S).
