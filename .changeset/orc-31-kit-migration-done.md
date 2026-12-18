---
level: patch
---

Panel migration to kit is complete: `core/state.js` and the transitional `LegacyView` are removed, the worker version in the header is a `ping` query, connection read errors and the “select an issue” hint in the tab are a `Notice` component; the gate gained checks that views do not search the document and that the import graph has no cycles (internal, no visible change).
