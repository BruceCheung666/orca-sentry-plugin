---
level: minor
---

Token scope check: after “Test”, a connection remembers its permissions. The connection row shows a “missing: …” or “not checked” badge, and the dialog hints which scopes to select in the Sentry token form and what they are for.
Issue actions get a `can()` helper: an action is disabled when the token lacks the required scope.
