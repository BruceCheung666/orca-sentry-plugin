# Workspace acceptance by the coordinator (checklist)

The order — `.claude/docs/process/coordinator.md` §3. Review on the substance is not
automated.

0. **`git status --short` in the main tree is empty.** Otherwise it is someone else's work: do not merge,
   list the files to the owner and ask with a picker: wait for the commit / `stash -u` →
   acceptance → `stash pop` (with a warning about a live session). Without the owner's choice
   do not stash and do not commit.
1. **Review** (§3.1): the diff on the substance against the ticket's checklist; contracts (manifest,
   handlers, response formats, capabilities); the worker's transcript if the diff is wider than the ticket;
   a solo run of the tests and `orca plugin validate` in the workspace.
2. **Base freshness**: in the workspace `git rebase main`; conflicts — return to the worker.
3. **Commit(s)** on the workspace branch in the format `type(orc-N): …` (`commits.md`), without
   trailers; the body — what/why.
4. **Merge**: in the main tree `git merge --ff-only <branch>`; remember preMerge.
5. **Gate in main** (`verification.md` tier 2; tier 3 if the UI/manifest changed).
   Red → `git reset --hard <preMerge>` (the tree was clean per step 0), return to the worker.
6. **Closing in one step**: `orca linear status set ORC-N --to Done` → `orca terminal send`
   a farewell → `orca terminal close --worktree path:<path> --all` → `orca plugin dev unload`
   (if it was loaded) → `orca worktree rm --worktree path:<path> --force` → **return the owner's
   dev plugin to main**: `orca plugin dev load <main tree path> --approve <fp>`
   (fp is printed by a run without `--approve`; check the access list). An epic is Done when all children are Done.
7. **Report to the owner**: the diff reviewed, the gate green, merged, Done. Push/tag — **only
   on the owner's word** (§4).

User arguments: $ARGUMENTS
