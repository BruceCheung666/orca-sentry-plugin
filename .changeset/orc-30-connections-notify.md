---
level: patch
---

Connections and notifications moved to kit: a `ConnectionsScreen` with `save`/`delete`/`setActive`/`test` mutations (the token never reaches the store, cache or logs in `save`/`test`), the connection list as one query per page, the tab's pinned connection in the `conn` store, the notification bar as a `NotifyBar` component with a `notify` store, and the new-issue check as a `notify.check` mutation (internal, no visible change).
