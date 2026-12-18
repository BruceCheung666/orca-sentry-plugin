# Changesets

One markdown file per user-visible or contract-breaking change. It is added in the ticket; the ticket
does not touch the version or `CHANGELOG.md` — the coordinator bumps them with `node tools/release.mjs`
(decision: `.claude/docs/decisions/0002-release-model.md`).

**The changeset text is written in English** (owner decision, 2026-12-18): it goes verbatim into `CHANGELOG.md`.
Describe the change for plugin users, in release-notes style; mark purely internal changes with
`(internal, no visible change)`.

Format — frontmatter with the level, then the description (one to three lines, goes into the CHANGELOG):

```markdown
---
level: minor
---

Issue list with search, filters and cursor pagination.
```

The file name is any slug; `orc-N-<what>.md` is recommended.

Levels for 0.x:

- `patch` — a bug fix or a compatible change;
- `minor` — a new feature or a change in the contract of handlers, storage keys or settings;
- `major` — a breaking change after 1.0.

Purely internal changes (tests, docs, refactoring without behavior change) need no changeset.
The release level is the maximum across files. `node tools/release.mjs --dry-run` prints the plan
without writing; `--root <dir>` sets another root.
