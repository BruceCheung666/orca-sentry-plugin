# Worker handoff (checklist)

The rules — `.claude/docs/process/worker.md` "Completion and report". Do not commit;
do not set Done.

1. **The gate once on the final state**: `node tools/build.mjs && node --test
   'tests/**/*.test.mjs' '.claude/hooks/*.test.mjs' && orca plugin validate .` → log to
   `/tmp/test-<tabId>.log`, the summary to chat.
2. **Cleanliness**: temporary files removed; `git status --short` — only the deliverable
   (sources + the built `panel/*.html`).
3. **Report** — a file in the workspace (for example `.claude/REPORT.md`, in .gitignore): the first
   paragraph — what was done and the gate result; `+++ ### Details` — files, limitations/deviations,
   open questions. Check that the collapsibles are paired.
4. **Comment**: `orca linear comment add ORC-N --body-file <path>` → readback
   `orca linear issue ORC-N --comments --json` (not truncated; do not run `comment add` again).
5. **Statuses**: `orca linear status set ORC-N --to "In Review"`; `orca worktree set
   --worktree active --workspace-status in-review --comment "ORC-N: in review"`.
6. **Report to the coordinator**: `orca orchestration send --to "<handle from the brief>" --from <your own>
   --type status --subject "ORC-N: ready for review" --body "<the report's first paragraph>"`. No
   live coordinator — duplicate it as text in the session and say so.
7. Wait for the review; edits after the report are allowed (they go into the review).

User arguments: $ARGUMENTS
