# 0012 — Full-screen tab: marker file, tab layout, pinned connection

Date: 2026-12-17. Decided by: the ORC-6 worker (the shape — the ticket and the owner decision of 2026-12-17 "the tab on the ORC-13 structure";
the `tab.show` event and the notifier's `text` field were agreed by the coordinator).

## Context

An Orca custom editor is opened only by a file (pitfalls "Orca: UI, tab, theme", ADR 0001 item 3). The tab must show
the list and the card side by side, reusing the sidebar views (ADR 0011), and later become the main workplace (ORC-12).

## Decision

1. **Marker** — `<workspace root>/Sentry.sentry`, contents `{"connectionId": string|null, "issueId": string|null}\n`
   (the format is frozen by the ticket). It is written by the worker (`worker/workspace.mjs`, handler `tab.open`, command `openTab`):
   the workspace — `workspace.readContext().workspaceId` → `workspace.list`, otherwise unambiguous name+branch; not found
   (or `workspace.list` failed) — `[workspace_not_found]`, on an ssh/runtime host — `[workspace_remote]`; in such
   cases the file is not written. The write does not follow links: `Sentry.sentry` as a symlink or a directory (for example a committed
   `-> ~/.zshrc`) → `[marker_not_file]` (lstat + `O_NOFOLLOW` against a race). `connectionId` is only explicit
   (the sidebar button); the status bar and the command write `null`, the active one is not substituted.
2. **Git exclude — as git finds it**: a `.git` directory → `.git/info/exclude`; a `.git` file (a worktree, including all
   Orca workspaces) → `gitdir:` → `commondir` → `<common>/info/exclude`. The line `Sentry.sentry` is appended once
   before the file is written (the marker does not appear in `git status` in any worktree of the repository); parallel `tab.open`s
   go through a queue. Directories are not created "just anywhere": `gitdir` and the common directory must exist and contain
   `HEAD` (otherwise exclude is skipped), falling back from `commondir` to `gitdir` — only on ENOENT, `mkdir` — only `info/`
   inside the common directory, without `recursive`. An exclude error is only logged.
3. **Opening** — `host.call('editor.open', { workspaceId, path: 'Sentry.sentry' })`. There is no CLI fallback:
   `editor.open` and `workspace.list` came in the same host API, and without `workspace.list` the tab cannot be opened anyway (jumping to a
   line via `orca file open` is a separate module, ORC-14). One retry after 400 ms, then `[tab_open_failed]`.
   A repeated `editor.open` does not create a second document — Orca focuses the open one.
4. **`tab.show`** (`EVENTS.tabShow`) — after opening, the worker sends `{ workspaceId, connectionId, issueId }` to all
   frames: if the marker did not change (the same issue, but a different one is selected in the tab), `onDidChange` will not fire. The tab listens to
   both the marker and the event; the pair for one call is handled by a queue, the second repeat is a no-op. The sidebar does not listen to the event.
   A tab in another workspace ignores the event: it takes its own `workspaceId` from the frame's `workspace.readContext` at start and
   at every show (`readContext` answers about the focused workspace — its own while the tab is visible); if it could not find out — it accepts all.
5. **Layout — a replaceable `layout` object in `shell.js`** (`render`, `headerTools`): by default the sidebar (the route's screen
   in `#main`, an "Open in tab" ("Открыть в табе") button in the header); `layouts/tab.js` replaces it in the tab. The `IN_TAB` branch
   (`!!window.orca.document`) is only in the `app.js` entry; views do not know about the tab.
6. **Tab**: `aside#side` — `viewIssues` (redrawn only when the connection changes), `main` — the route's screen:
   `issue` → `viewIssue`, `connections` → `viewConnections`, `issues` → the hint "select an issue" ("выберите issue"). Without a connection —
   the connections screen at full width (`body.no-side`). `innerWidth <= 820` → `body.compact`, the list is a drawer (a button
   in the header, a dimmer); on the `issues` route the drawer is open by itself.
7. **Pinned connection**: `state.pinConn`/`pinnedId` + `pickConn(data)` in `core/state.js` — views take the
   connection through it instead of `activeId`. The tab pins the connection from the marker (or the active one at start), and
   `connections.changed` does not switch it; it is changed only by user actions: a selection in the tab (which also makes the
   connection active, as in the sidebar), `tab.open` with a different explicit `connectionId`. A status bar click does not
   re-pin the tab (`connectionId: null`). A deleted pinned one → the active one.
8. **The text of the `openTab` command result** — in the panel's language via `notifier.text` (`t`, `errorText`; ADR 0009).

## Verified live (2026-12-17, Orca 1.4.311)

- Delivery of `tab.show` to the frame was **not proven** live: when the plugin dev folder = the workspace, writing the marker triggers a
  dev reload and the frame is remounted (it starts from the marker, the event goes out before the subscription), while `shot --editor` mounts
  a new frame every time. The workspace filter is covered by a unit test (`tabShowTarget`). To be checked on an installed
  plugin (not a dev folder) — ORC-12.
- `workspaceId` is the same in the worker's `readContext`, the tab frame's `readContext` and `workspace.list`
  (`identity:wt2:local:<uuid>`): the frame in orc-6 got the id of orc-6 from `workspace.list`.
- A live tab (a window snapshot `shot --window`) is remounted after a dev reload and starts from the marker. A restart of the
  Orca window was not checked (the owner's window).
- Deleting the marker file does not close an open tab — the frame lives on; there is no way to close a tab from the CLI.
- Cmd/Ctrl shortcuts (from the code of Orca's frame shell, not live): in a custom editor frame Orca listens to `keydown` with
  Cmd/Ctrl in the capture phase and forwards it to the host as `editor.keydown` without calling `preventDefault` — the frame
  gets the event, but Orca may run its own shortcut in parallel. Our own Cmd/Ctrl shortcuts in the tab — only after
  a live check (ORC-12).

## Consequences

- A new layout page = a module in `layouts/` + `PAGES` in `tools/build.mjs`; screens are still `views/`.
- Reopening on the same issue works only with a live worker (`tab.show`); after a restart — from the marker.
- The "N new" counter in the tab refers to the active connection (the ORC-8 poller), even if the tab is pinned to another one.

## Note (ORC-23): the layout is partially superseded by [0014-kit.md](0014-kit.md)

Date: 2026-12-17. **The migration is complete (ORC-31, epic ORC-26): the replacements of items 5–7 are final** — items 5–6 were replaced by the ticket
"slots + `Outlet`" (ORC-27), item 7 — by "connections and notifications" (ORC-30).

- **Items 1–4, 8 — stay in force** (marker, git exclude, `editor.open`, `tab.show` with the queue for the "marker + event" pair and
  the workspace filter, the `openTab` text).
- **Item 5 (the replaceable `layout` object in `shell.js`) — replaced.** Layouts are the components `SidebarLayout`/`TabLayout`
  (`layouts/`) with the slots `header`, `banner`, `main` (+ `side` in the tab) in an `Outlet`, `layout.show(route)` is the only
  point of changing the screen (a screen is a description `{ Cls, props }`, set by `showMain`; `LegacyView` was removed in ORC-31); the choice by `IN_TAB` is still
  only in the `app.js` entry; views do not know about the tab and do not look for slots across the document (ADR 0014 item 6).
- **Item 6 (what is where in the tab) — stays in force in behavior**, the mechanism is new: `IssueList` in `side` is recreated only when
  the connection changes, the route's screen is in `main`; `body.no-side`, `compact`/drawer — as before; `tabSeq` and
  the `sideConnId` DOM check go away (a synchronous `Outlet.show`).
- **Item 7 (pinned connection) — stays in force by the rules**, the storage is new (the connections ticket, in one step):
  `pinConn`/`pinnedId` — the `conn` store, `pickConn` — a selector over the data of the `connections.list` query (one key per
  page, ADR 0014 item 5).
