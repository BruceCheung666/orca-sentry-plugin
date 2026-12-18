# Delivery — periodic plan review and prioritization

The "delivery" cycle: an analysis of the plugin's state and the plan — what is built versus
what was intended, rebuilding the task queue, prioritization. Started at the
owner's initiative or after each stage closes (MVP → stage 2 → stage 3).

## Reading order (inputs)

1. **`CLAUDE.md`** — guardrails and pitfalls.
2. **Docs**: [process/](process/README.md), [decisions/](decisions/README.md)
   (accepted decisions and stage boundaries), [pitfalls.md](pitfalls.md).
3. **The last review** — the freshest one in `reviews/` (if any).
4. **Linear**, the "Orca Sentry Plugin" project: the board, tickets in progress (`orca linear
   issue ORC-N --full --json`, `--comments --json`), blocking relations.
5. **Code and history**: `git log --oneline` since the date of the previous review; selectively —
   the changed files.

## What to check (checklist)

### A. Decision drift
- New things in code versus [decisions/](decisions/README.md) and the CLAUDE.md guardrails
  (dependencies, secrets, org-scoped API, capabilities, untrusted text):
  a deviation is either a new ADR or a defect.
- The panel ↔ worker contract: handler names and response formats have not diverged between
  `app.js` and `main.mjs`; new handlers are covered by tests.

### B. Implementation and reliability
- Runtime paths without error handling (Sentry network failures, 401/403/429, timeouts),
  responses > 1 MiB, token leaks into logs/panel responses.
- Gate health on main: build + tests + `orca plugin validate .` green; smoke in
  a live Orca if the UI/manifest changed.

### C. Plan state
- Each ticket of the previous plan: Done / In Progress / Blocked / Backlog; blockers
  are really Done; relations are set.
- Do not touch started/completed/canceled tickets; Postponed — the owner only.
- Sync Blocked manually.

### D. Priorities and queue
- Rebuild the "Execution queue" — vertically top to bottom within a priority:
  critical-path blockers → the critical path to the nearest stage → parallel
  tracks → Blocked in its place → Backlog below all; epics are not in the queue.
- A scope conflict (`panel/app.js`, `worker/main.mjs`) → strictly sequential.
- Set priorities in Linear (`orca linear priority set <id> --to …`).

### E. Linear hygiene
- Everyone has an assignee; relations, not text; descriptions in collapsibles; clarifications are
  appends with a date.

## Procedure

1. Read the inputs, record the date.
2. Run the A–E checklist.
3. Create the review doc `reviews/YYYY-MM-DD-delivery-review.md` (structure below);
   agree disputed vision changes with the owner in chat before recording.
4. Linear: new tasks (`orca linear create --team ORC --project "Orca Sentry
   Plugin" --assignee me …`), clarifications, relations, priorities.
5. Report to the owner: what changed, the new queue; review docs are committed only
   on the owner's explicit request.

## Review doc structure

```text
# YYYY-MM-DD — delivery review
## Context (what triggered it, the period)
## Verdict (brief)
## Decision changes (if any; otherwise "none")
## Strengths (keep)
## Weaknesses / new risks (with files and lines)
## Plan (stages, changes versus the previous review)
## Execution queue (top to bottom at equal priority)
## Linear link (created/changed/statuses)
```

## Anti-goals

- Does not edit tickets in started/completed/canceled; does not resume Postponed.
- Does not over-abstract: a new layer/package — only with a proven need.
- Does not commit without the owner's explicit request; does not touch permission files.
