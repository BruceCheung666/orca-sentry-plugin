---
level: patch
---

Panel layout moved to kit slots: the header is a component, sidebar and tab screens are mounted through a transitional `LegacyView` adapter, and a shared `ctx` carries query-core, the logger and DevTools adapters (internal, no visible change).
