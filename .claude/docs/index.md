# Docs Router — what to read by task type

CLAUDE.md auto-loads only the skeleton: commands, guardrails, universal pitfalls.
Profile-based reading follows the table; "do not read" exists so as not to burn context.

| Task profile | Must read | As needed | Do not read |
|---|---|---|---|
| `plugin-dev` — plugin code (worker, panel, manifest) | [pitfalls.md](pitfalls.md), [decisions/](decisions/README.md) | Orca types `/Applications/Orca.app/Contents/Resources/plugins/types/*.d.ts` (targeted, grep by method), the Git Control reference (`/tmp/orca-git-ext-src/repo`; if absent — clone `SatangBudsai/orca-git-extension` into an empty folder), docs.sentry.io via context7, [verification.md](verification.md) (before handing in) | [process/coordinator.md](process/coordinator.md), [delivery.md](delivery.md), [reviews/](reviews/) |
| `coordinator` — planning, tickets, handing out work | [process/README.md](process/README.md) (worker/coordinator/linear/commits/workspaces), [team.md](team.md), [delivery.md](delivery.md) | [index.md](index.md) (addressing agents), [decisions/](decisions/README.md), [pitfalls.md](pitfalls.md), [templates/ticket.md](../templates/ticket.md) | the whole Git Control reference code |
| `delivery-reviewer` — review of the plan/results, the queue | [delivery.md](delivery.md), [process/linear.md](process/linear.md), [decisions/](decisions/README.md) | [reviews/](reviews/), [pitfalls.md](pitfalls.md) | the whole panel code |
| `researcher` — research without code edits | [pitfalls.md](pitfalls.md) | [decisions/](decisions/README.md), [reviews/](reviews/), Orca types, docs.sentry.io | — |
| `worker` — a code worker in an orca workspace | [process/worker.md](process/worker.md), [process/commits.md](process/commits.md), [pitfalls.md](pitfalls.md) | [process/linear.md](process/linear.md) (report comment), [verification.md](verification.md), [decisions/](decisions/README.md) | [process/coordinator.md](process/coordinator.md) (the receiving side's role) |

The `kit/` code (the panel core: component, store, query wrapper, logger/DevTools) and `panel/vendor/` (third-party code as is) — the contract
is in [decisions/0014-kit.md](decisions/0014-kit.md); the boundary rules — `tests/kit-boundary.test.mjs`, vendor is edited only by
`node tools/vendor.mjs`.

The listing screenshots (`assets/screenshots/`) are made by `node tools/screenshots.mjs` (fake Sentry, scenarios as data in
`tools/screenshots/scenarios.mjs`): prerequisites and modes — [process/release-checklist.md](process/release-checklist.md), section "The screenshots".

A disputed case — read both must-read columns. The ticket statement template —
[templates/ticket.md](../templates/ticket.md); Linear markup — [process/linear.md](process/linear.md).
Checks after tasks — [verification.md](verification.md). Reviews and research —
[reviews/](reviews/), [research/](research/) (on direct request).
