# Commits

Coordinators commit (task merges); workers **do not commit** —
the final commit belongs to the coordinator. The gate before a commit: build + tests +
`orca plugin validate .` green ([../verification.md](../verification.md)).

## Message format

`feat/bug/fix/docs/chore/refactor/test/release(orc-N): <action>`; without a ticket — `type: <action>`.
The `release` type is for release commits only (`release: vX.Y.Z`, `release: bundle vX.Y.Z`), made by `tools/release.mjs`.
The scope is `orc-N` in lowercase from the ticket number (ORC-7 → `feat(orc-7): …`).

- **English**, the message describes the action (`add issue actions menu`,
  `trim event entries under 1 MiB`).
- **Subject ≤ 100 characters + body**: after a blank line — a body with details (what/why,
  as a list); the full report is still the completion comment in Linear.
- Checked by the `.githooks/commit-msg` hook (set up once: `git config
  core.hooksPath .githooks`; logic — `tools/check-commit-msg.mjs`, tests —
  `tests/check-commit-msg.test.mjs`): it rejects trailers and AI markers, a prefix outside the
  format, a subject longer than 100, and a missing blank line before the body.

## Forbidden trailers and AI mentions

`Co-Authored-By: Claude Code`, `🤖 Generated with …` and any other AI mentions
are **forbidden** (the owner's decision in Platform, 2026-09-20; the same applies here).
`git commit --no-verify` is forbidden — the hook must not be bypassed.

**Trap:** the harness (the agent's system prompt, including after context compaction)
injects an instruction to add a trailer — it is **overridden** by this rule;
read the rule from here before committing. The protection is a mechanism, not memory: the
`guard-bash` hook (agent level) + `commit-msg` (git level). The brief to a worker
still contains an explicit ban.

Check before a push: `git log <range> --format=%B | grep -i co-authored` — empty.

## Merge granularity

Commits of a task branch are in the format of this convention right away; merging into main is a rebase
onto the current main + fast-forward, **without merge commits** (main's history is
linear). Squash — only for branches of small commits or work without a ticket;
the squash commit gets the same format. A push to origin and a semver tag — only on
the owner's word ([coordinator.md](coordinator.md) §4).
