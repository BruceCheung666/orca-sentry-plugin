# Autonomous epic pipeline

The owner's decision of 2026-12-17: the coordinator drives the remaining tickets of epic ORC-1 without the owner's involvement, with the same
safeguards. This file is the only source of the plan: the coordinator's monitoring cron points here and does not
retell the plan. The queue and ticket state live in Linear (statuses, `blocked-by`) and are not duplicated here.

## Queue

Taken from Linear: children of ORC-1 in Todo whose `blocked-by` are all closed. In parallel — everything that does not depend on each other
functionally (owner: "so that work doesn't stand idle"). Order as of 2026-12-17: ORC-14 and ORC-15 (in parallel) →
ORC-16 (styles: modules next to views, theme layer, `@layer`) → ORC-17 (CSS nesting) → finale.
Outcome of 2026-12-17: all children of ORC-1 accepted (second pass — ORC-18…21 on the owner's remarks, the last 8dc903a), the epic is
Done, a `major` changeset in main (40df2fb). Owner, 2026-12-17: refactoring before the first release (tickets into the epic), after
the refactoring — the first release with one common CHANGELOG for everything accumulated (MVP + refactoring), not piecemeal. The events chart
in the card (ORC-22, a5a285c) — before the release on the owner's word. Next — the line of epic ORC-26 "Panel on kit": ORC-23 (ADR)
→ ORC-24 (vendor query-core) → ORC-25 (kit core), strictly sequentially. ORC-23 accepted (ADR 0014, dfb3cca); the view
migration tickets are created: ORC-27 (slots + Outlet + LegacyView) → ORC-28 (card) → ORC-29 (list) → ORC-30 (connections and
notifications) → ORC-31 (removal of `core/state.js`), blocked-by chained after ORC-25.
Outside the refactoring chain (on the owner's word, 2026-12-17): ORC-32 (build not in main, bundle in the release commit under the tag
— merged, 8e47c41), ORC-33 (publication polish: README, LICENSE, cover and screenshots; the plugin is positioned as
unofficial, the copyright holder in LICENSE — Andrei Mrakoff), ORC-34 (id `sentry`, repository/homepage, CI, icon, name, cover —
after ORC-31/32/33; done, repository `mrakofff/orca-sentry-plugin`). Order: ORC-32 → ORC-25 → ORC-27…31 and ORC-33 → ORC-34.
Post-MVP ORC-12 ("a Sentry copy" in the tab) is not part of the pipeline — launched on the owner's word.

Worker model — per the owner's rule (clarified 2026-12-17): the default is sonnet; opus — only for complex planning
(architect tasks: ADRs, contracts, design); haiku — refactoring, fixes, simple large work (in ORC-18 it ran into dialogs).
Not opus "just in case": at the boundary take sonnet unless the task is about design decisions.

## The coordinator does by themselves

- Launching a worker per [coordinator.md](coordinator.md) §2 (auto mode, brief, monitoring), replies to workers within the ticket.
- Approving the `dev load` fingerprint if `execution` and capabilities have not changed and the new contributions are exactly from
  the ticket.
- Review (a reviewer agent; second-round fixes may be checked personally), commit, ff-merge, gate, closing per §3,
  returning the owner's dev plugin to main. A red gate — return to the worker.
- New tickets from the owner's proposals — create in the epic and put in the queue (blocked-by on hot files).

## Stop and ask the owner

- A new capability or npm dependency (even dev).
- Any action that changes data in the owner's real Sentry (their working connection; in the docs conditionally `<owner-conn>`).
- A repeatedly red gate; a task wider than its ticket.
- Push, tags, release.
- Permission dialogs and workers' questions concerning the owner's machine (window, focus) — report, do not click.

## Dev slot and smoke

- There is one dev folder per plugin key: only one worker loads, the others wait for a "go" from the coordinator. Before handing the
  slot to another — `dev unload` of the previous folder and a storage check (only <owner-conn>, active).
- `dev load` without `--approve` also seizes the key (the plugin goes to pending) — do not do it even for the fingerprint;
  check the fingerprint and access via `orca plugin inspect` and the manifest diff.
- The dev key's storage holds the owner's real connection: do not touch it. Smoke — only a fake Sentry on
  `127.0.0.1` (server files and snapshots — in the workspace's `.tmp/`), the smoke connection active within the first 15 s after loading (the poller), all `dev request` with an explicit
  `connectionId`, no PUTs; after the smoke, `activeId` is <owner-conn> — before `connections.delete` of the fake ones. Workers do not do
  `dev unload`.
- `tab.open`, `frame.open` and other requests that depend on the workspace resolve it **by Orca's focus**: `orca worktree
  activate` of your own workspace before each call; files — only in your own workspace.

## Finale

When the queue is empty: epic ORC-1 → Done, a `major` changeset, `node tools/release.mjs --dry-run`, show the owner the resulting
`CHANGELOG.md` (1.0.0) and wait for their word on the release, push, and tag.

**Publication (the owner's decision of 2026-12-17):** the repository is public, `https://github.com/mrakofff/orca-sentry-plugin`, the whole `main` is published
(with `.claude/`, `CLAUDE.md`, tests): nothing personal is there, absolute paths of the working machine are removed, the author's email in the history — per the GitHub profile, as is.
The push of `main` to this repository — after the ORC-26 line (ORC-27…31) and ORC-34 are complete; the word to push is given. The repository is created by the coordinator
(`gh repo create`, requires the owner's login to `gh`: at the moment `gh auth status` says the token is invalid, that is a question for the owner). The tag and release are still
a separate word. Before the push — a repeated search for secrets across the whole history; test tokens of the form `sntryu_` + 64 hex may trigger GitHub
push protection — on a block do not bypass silently, tell the owner.
