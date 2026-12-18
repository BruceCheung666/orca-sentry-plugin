---
level: patch
---

The issue list loads 25 issues per page and waits up to 30 s for slow Sentry hosts (the new-issues check too); when a background refresh times out, the list shows a "data may be out of date" bar with a Refresh button instead of an error toast.
