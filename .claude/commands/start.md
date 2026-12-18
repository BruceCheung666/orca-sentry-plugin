# Worker launch (coordinator checklist)

There is no launch script yet — steps by hand, strictly in order; skipping a step is
an incomplete launch. Details — `.claude/docs/process/coordinator.md` §2.

1. **Duplicates** (§2.6): `orca worktree list`, `orca terminal list`, `git branch -a | grep -i
   orc-N`, the ticket's status/assignee. A duplicate → stop, ask the owner.
2. **Model** — by the owner's rule (2026-12-17), if not named in the command: opus — complex
   or requiring special care; sonnet — ordinary or large but not complex; haiku —
   refactoring, fixes, simple but large. The choice and reason — one line in the report.
3. **Workspace**: `orca worktree create --linear-issue ORC-N --setup skip --base-branch main`
   (without `--agent`). Compare the workspace's `git log -1` with main.
4. **Statuses**: `orca worktree set --worktree path:<path> --workspace-status in-progress
   --comment "ORC-N: start"`; `orca linear status set ORC-N --to "In Progress"`;
   the parent epic from Todo/Backlog → In Progress.
5. **Brief**: fill in `.claude/templates/brief.md` from the ticket's sections → write it to
   `<path>/.claude/BRIEF.md`. Explicitly: scope, prohibitions, whether `dev load` is allowed, the coordinator's handle.
6. **Agent**: `orca terminal create --worktree path:<path> --title "агент: ORC-N" --command
   "claude --permission-mode auto [--model '<full id>']"` → `orca terminal
   wait --terminal <handle> --for tui-idle` → `orca terminal send --terminal <handle> --text
   "Read .claude/BRIEF.md and start working on ORC-N." --enter` → `terminal read`:
   the text appeared as a user turn.
7. **Monitoring** (§2.2): a background `orca terminal wait … --for tui-idle --timeout-ms 570000`
   + a session cron every 3–5 min (inbox, `git diff --stat`, reflog). The title of your own tab
   `Куратор: ORC-N` — only with two sources of your own handle (§2.5).

User arguments: $ARGUMENTS
