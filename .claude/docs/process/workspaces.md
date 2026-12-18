# Workspaces and delegation

A git worktree is the standard tool for **parallel development**: an agent works on its own
branch in an isolated copy without disturbing the main tree, and afterwards the result is
merged. The tool is **Orca** (`orca worktree …`), not raw `git worktree`:
Orca tracks the checkout, terminals, and status cards; guide — the `orca-cli` skill.

## Delegation — only through orca workspaces

Any delegated agent that edits code is launched in a child
orca workspace (`orca worktree create … --linear-issue ORC-N …`), not as an
in-process subagent (Agent tool) and not in the main tree.

- **Research/info agents are ordinary in-session Agent calls**, without workspaces:
  "just call the agents in the session, each gathers the info, hands it to you, and you
  think it all over, don't stage a carnival for every request" (the owner).
- **A different task — its own workspace, branch, and agent**: do not give one agent
  tasks back to back, even related ones — context accumulates and quality drops after
  compactions. Dependencies — a relation block in Linear.
- Sequential tickets for one agent — step-by-step handover: each ticket is
  handed in completely (report + pause), the coordinator reviews, commits, and with the command
  "continue" releases the agent to the next one.
- The workspace/branch name has a type prefix: `feature/orc-N-slug`, `bugfix/orc-N-slug`,
  `docs/…`, `chore/…`.

## Creation

```bash
orca worktree create --linear-issue ORC-N --agent claude --setup skip --base-branch main
```

- **`--base-branch main` is mandatory** (the `guard-bash` hook rejects without it): Orca
  does not `git fetch` on create — without the flag the base resolves from `origin/main`,
  which lags behind the local main (merges go locally, the push — on the owner's
  word). The flag resolves to `refs/heads/main` — always current.
- `--setup skip` is safe: the plugin has no dependencies and no `node_modules`, so there is
  nothing to install. The node_modules symlink traps from Platform do not carry over here.
- create is duplicated on a repeated run — before creating, check `orca
  worktree list`; it returns the full id `id:<repoId>::<path>` — use it
  whole. Check the base with `git log -1` against main before the brief.
- Parenthood is not optional: `--parent-worktree active` for related work;
  `--no-parent` for delegated agents is an error.
- Raw `git worktree` is acceptable when Orca state is not needed (a one-off check of a commit
  gate): place it in `/tmp`, delete it afterwards.

## Dev-loading the plugin from a workspace

`orca plugin dev load <workspace path>` overrides the installed plugin with the same
key — **Orca holds one dev folder per key at a time**: two workers who both
loaded their workspace will clobber each other. The smoke in a live Orca is done by whoever
the brief explicitly allowed; the others — only `validate`/`inspect`/tests.
After acceptance — `orca plugin dev unload` of the workspace, so that Orca does not hold
a deleted folder.

## Card statuses

The coordinator maintains statuses personally: the card (`--workspace-status`) reflects
the real state. Agent working → `in-progress` + a current comment; the turn is
finished, a review is needed → `in-review`; after the merge the card goes away together with
the workspace. The agent does not touch statuses except those prescribed by the brief (the standard brief
prescribes switching to `in-review` on handover).

## Acceptance and closing

Review order — [coordinator.md](coordinator.md) §3. Closing is **one step of
acceptance**: review → commit → ticket Done → silencing the session (`orca terminal send`
farewell → `orca terminal close --worktree path:<path> --all`) → `orca worktree
rm --worktree path:<path> --force`. Do not delete a workspace with a branch before the merge;
"card in-review ≠ the agent has stopped": with an active agent — do not merge and do not
kill the workspace.

Selector quirks: `orca terminal close --terminal <handle>` — a bare handle without the
flag does not work; `orca worktree rm --worktree name:<displayName> --force` —
the selector is mandatory, a bare name and `--worktree issue:<N>` do not resolve.

## Someone else's WIP and duplicates

- Uncommitted changes in main that the coordinator did not make: do not stash anything
  silently — ask the owner, merge on their signal; the task's commit waits in the
  workspace.
- Before launching a worker — a duplicate check (workspaces/branches/ticket status):
  [coordinator.md](coordinator.md) §2.6. Do not close someone else's worker.
