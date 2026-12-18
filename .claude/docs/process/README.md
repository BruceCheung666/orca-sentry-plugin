# Process — process rules

Carried over from the Platform project (LSD Inc.) on 2026-12-16 and adapted for the plugin:
bun/monorepo-specific parts removed, `scripts/agent/*` scripts replaced with manual
checklists (`.claude/commands/`). One fact — one file; a new rule is added as
lines in the matching topic file; an incident that serves as precedent goes in a separate
file in [incidents/](incidents/) with a one-line link from the rule.

| File | What is here |
|---|---|
| [worker.md](worker.md) | worker rules: scope, iterations, report, mail watcher |
| [coordinator.md](coordinator.md) | coordinator rules: ceremony, launch, monitoring, acceptance, main/pushes, hooks |
| [linear.md](linear.md) | Linear: where tasks live, ticket formulation, statuses, markup, readback, CLI quirks |
| [commits.md](commits.md) | commit format, trailer ban, merge granularity |
| [workspaces.md](workspaces.md) | workspaces: delegation, creation, card statuses, closing |
| [release-checklist.md](release-checklist.md) | the plugin release and catalog listing: images, pre-tag validation, tag, push, listing check |
| [autonomous.md](autonomous.md) | autonomous epic pipeline: queue, coordinator boundaries, dev slot and smoke, finale |

Related docs: ticket template — [../../templates/ticket.md](../../templates/ticket.md);
helper roles — [../team.md](../team.md); delivery cycle — [../delivery.md](../delivery.md);
checks/gates — [../verification.md](../verification.md).

Rule: **the owner's memory holds personal preferences and pointers; process
rules live only in the repo**, here.
