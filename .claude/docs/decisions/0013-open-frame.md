# 0013 — Open a stack trace frame in the editor: suffix search, `orca file open`, fallback `editor.open`

Date: 2026-12-17. Decided by: the ORC-14 worker (the `frame.open` contract is frozen by the ticket; jumping to a line via the CLI is an owner
decision of 2026-12-17 based on the ORC-12 research).

## Context

A Sentry frame does not know where the code lies on the user's machine: `abs_path` is the CI build path (`/home/ci/build/src/a.py`), a bundle URL
(`https://cdn/static/js/main.js`), a virtual scheme (`webpack:///./src/a.ts`, `app:///src/a.ts`); `filename` is
relative (`./src/a.ts`); for the JVM the package is only in `module` (`com.example.Foo` + `Foo.java`). The host
`editor.open { workspaceId, path }` does not accept a line (`orca-host.d.ts`) — only the CLI
`orca file open --line/--column` can do a position.

## Decision

1. **Normalization** (`pathSegments`): the URL scheme and host are stripped together with query/hash, then `%xx` decoding, `\` →
   `/`, the drive letter, the segments `.` and `~`; `..` cuts off everything before it (the last one) — a suffix cannot rise above the root.
   Empty, NUL, longer than 2048 — no candidate; depth — the last 32 segments.
2. **Candidates** from the most precise: `absPath`, `filename`, `module` → a package path with the extension from `filename`
   (`$Inner` is stripped). Without an extension in `filename` the module is not guessed (we do not substitute `.py`/`.java`).
3. **Search** — the suffixes of **all** candidates in one queue from long to short (down to the base name; at equal
   length — the order absPath → filename → module), `path.join(root, …)` + `stat`: the first **file** whose `realpath` is inside the
   `realpath` of the workspace root is the answer (a symlink pointing outside is skipped, the search goes on). A shared queue — so that
   a same-named file at the root (`Foo.java` from filename) does not outrun a more precise path (`com/example/Foo.java` from module). The tree is not walked, files are not read: at most ~3 × 32 `stat`s. A match by the base name alone
   is allowed — there is no other source of truth, and the error is visible immediately (the wrong file opened).
4. **Workspace** — `resolveWorkspace` from ADR 0012 (Orca focus). `workspace_not_found`, a non-absolute root path or
   a root that is not a directory/inaccessible → the response `{ opened: false, reason: 'no_workspace' }` (otherwise suffixes would be searched from the worker's
   cwd, and `realpath` would throw a raw ENOENT without a code); a remote host (`workspace_remote`) — an error with a translation
   shared with the tab ("the Sentry tab and files open only in a workspace on this computer" — "таб Sentry и файлы открываются только в workspace на этом компьютере"): the worker
   cannot stat a foreign host.
5. **Opening** — `execFile(<orca>, ['file', 'open', <absolute path>, '--worktree', 'path:<root>', '--line', N,
   '--column', M, '--focus', '--json'])`, no shell, a 15 s timeout, success is `ok: true` in the JSON output (as in Git Control).
   The binary (`orcaCliCandidates`): `ORCA_CLI_COMMAND` → `ORCA_CLI_BIN_DIR/orca` (Orca sets them for its processes) →
   `process.resourcesPath/bin/orca` → from the `execPath` directory `resources/bin/orca` and `../bin/orca` (as in Git Control).
   The worker's `cwd` is not a candidate — an arbitrary directory must not be able to slip in a binary. Only an absolute existing path;
   `.cmd`/`.bat` are skipped (they cannot be run without a shell, and we do not enable a shell).
6. **Fallback** — the CLI not found, crashed, returned non-JSON or `ok: false` → `editor.open { workspaceId, path: <rel.> }`
   (the file opens without a line, the response has `line: null`, the reason is in `orca.log`). No `editor.open` or it failed →
   `[file_open_failed]`.
7. **Panel** (`views/frame-open.js`): for a frame with `absPath`/`filename` the file name is a button (in-app and system frames
   alike: whether the file is found decides); a click does not collapse the frame (`preventDefault` in `summary`). `not_found` /
   `no_workspace` — a `frame.*` toast, an error — `errText`. `connectionId` goes into the request per the contract, the worker does not
   use it.

## Consequences

- A known limitation: only the suffixes of the frame path are checked, so a file lying deeper than the frame says is not
  found — `not_found`. This happens in Maven/Gradle (`module` gives `com/example/Foo.java`, while the file is in
  `src/main/java/com/example/Foo.java`) and in monorepos where CI built from a different prefix (`/ci/app/src/a.ts`, while in the
  workspace it is `packages/app/src/a.ts`).
- A monorepo with identical path tails (`packages/*/src/index.ts`) may open the wrong package if the CI prefix did not
  match on any long suffix. Both cases are cured only by knowing the build root (a "path prefix" setting on the
  connection) — not in the MVP.
- Smoke (2026-12-17): `frame.open` was checked via `dev request` (the CLI opened files at the line and column). The mouse click itself
  in the panel was not checked: `shot --act` does not accept an html panel and requires a collapsed window. The owner will click after the merge.
- The workspace is taken by Orca focus, not by the tab/sidebar the click came from: with several windows it will open in the
  focused one.
